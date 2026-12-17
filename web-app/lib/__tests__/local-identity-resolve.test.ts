import test from "node:test";
import assert from "node:assert/strict";

process.env.NEXT_PUBLIC_SUPABASE_URL ||= "http://localhost";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "x";

type Row = { id: string; email: string; tpc_sub: string | null };

/** Minimal in-memory stand-in for the supabase-js profiles query builder. */
function fakeSvc(rows: Row[]) {
  const log: string[] = [];
  const svc = {
    from(_t: string) {
      const q: any = { filters: [] as Array<(r: Row) => boolean>, mode: "select", patch: null, ins: null };
      const run = () => {
        if (q.mode === "update") {
          const hit = rows.filter((r) => q.filters.every((f: any) => f(r)));
          if (q.patch.tpc_sub && rows.some((r) => r.tpc_sub === q.patch.tpc_sub && !hit.includes(r))) {
            return { data: null, error: { message: "unique violation" } };
          }
          hit.forEach((r) => Object.assign(r, q.patch));
          log.push("update");
          return { data: null, error: null };
        }
        if (q.mode === "insert") {
          rows.push({ tpc_sub: null, ...q.ins });
          log.push("insert");
          return { data: { id: q.ins.id, email: q.ins.email }, error: null };
        }
        const data = rows.filter((r) => q.filters.every((f: any) => f(r)));
        return { data, error: null };
      };
      q.select = () => q;
      q.eq = (c: keyof Row, v: string) => (q.filters.push((r: Row) => r[c] === v), q);
      q.in = (c: keyof Row, v: string[]) => (log.push("in"), q.filters.push((r: Row) => v.includes(r[c] as string)), q);
      q.ilike = () => { throw new Error("ilike must not be used"); };
      q.limit = () => q;
      q.update = (p: any) => ((q.mode = "update"), (q.patch = p), q);
      q.insert = (i: any) => ((q.mode = "insert"), (q.ins = i), q);
      q.maybeSingle = () => run();
      q.then = (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
      return q;
    },
  };
  return { svc: svc as any, log };
}

async function resolve(rows: Row[], ctx: any, emails: string[] = [], token: string | undefined = "tok") {
  const { resolveForgeProfileWith } = await import("@/lib/auth/local-identity");
  const f = fakeSvc(rows);
  const out = await resolveForgeProfileWith(ctx, token, { svc: f.svc, fetchEmails: async () => emails });
  return { out, log: f.log };
}

test("fast path: tpc_sub already matches, no email lookup", async () => {
  const rows = [{ id: "p1", email: "a@x.com", tpc_sub: "S" }];
  const { out, log } = await resolve(rows, { sub: "S" });
  assert.deepEqual(out, { id: "p1", email: "a@x.com" });
  assert.ok(!log.includes("in"));
});

test("matches on a non-primary verified email and links NULL tpc_sub", async () => {
  const rows = [{ id: "p1", email: "old@x.com", tpc_sub: null }];
  const { out } = await resolve(rows, { sub: "S", email: "new@y.com" }, ["new@y.com", "old@x.com"]);
  assert.equal(out?.id, "p1");
  assert.equal(rows[0].tpc_sub, "S");
});

test("re-links a stale/different tpc_sub on verified-email match", async () => {
  const rows = [{ id: "p1", email: "a@x.com", tpc_sub: "STALE" }];
  const { out } = await resolve(rows, { sub: "S" }, ["a@x.com"]);
  assert.equal(out?.id, "p1");
  assert.equal(rows[0].tpc_sub, "S");
});

test("refuses on ambiguous multi-profile match", async () => {
  const rows = [
    { id: "p1", email: "a@x.com", tpc_sub: null },
    { id: "p2", email: "b@x.com", tpc_sub: null },
  ];
  const { out } = await resolve(rows, { sub: "S" }, ["a@x.com", "b@x.com"]);
  assert.equal(out, null);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.tpc_sub === null));
});

test("auto-creates keyed to sub + primary email when none match", async () => {
  const rows = [{ id: "p1", email: "other@x.com", tpc_sub: null }];
  const { out } = await resolve(rows, { sub: "S", email: "Me@Y.com" }, ["me@y.com", "alt@y.com"]);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].tpc_sub, "S");
  assert.equal(rows[1].email, "me@y.com");
  assert.equal(out?.id, rows[1].id);
});

test("no verified email: never links or creates", async () => {
  const rows = [{ id: "p1", email: "a@x.com", tpc_sub: null }];
  const { out } = await resolve(rows, { sub: "S", email: "a@x.com", claims: { email_verified: false } }, []);
  assert.equal(out, null);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].tpc_sub, null);
});

test("duplicate rows for one profile id do not count as ambiguous", async () => {
  const rows = [{ id: "p1", email: "a@x.com", tpc_sub: null }];
  const { out } = await resolve(rows, { sub: "S" }, ["a@x.com", "A@X.com"]);
  assert.equal(out?.id, "p1");
});

test("wildcard chars are literal: a_b@x.com does not match aXb@x.com", async () => {
  const rows = [{ id: "p1", email: "aXb@x.com", tpc_sub: null }];
  const { out } = await resolve(rows, { sub: "S" }, ["a_b@x.com"]);
  assert.notEqual(out?.id, "p1");
  assert.equal(rows[0].tpc_sub, null);
  const rows2 = [{ id: "p2", email: "a_b@x.com", tpc_sub: null }];
  assert.equal((await resolve(rows2, { sub: "S" }, ["a_b@x.com"])).out?.id, "p2");
  const rows3 = [{ id: "p3", email: "abc@x.com", tpc_sub: null }];
  assert.notEqual((await resolve(rows3, { sub: "S" }, ["%@x.com"])).out?.id, "p3");
});

test("normalizeEmails drops unsafe values and dedupes", async () => {
  const { normalizeEmails } = await import("@/lib/auth/local-identity");
  assert.deepEqual(normalizeEmails(["A@x.com", "a@x.com", 'b"@x.com', "c@x.com),d", 5, "e f@x.com"]), ["a@x.com"]);
});
