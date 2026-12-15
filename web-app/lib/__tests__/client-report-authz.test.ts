/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { loadClientReport, authorizeReferencedThreads } from "../client-report/build";

const P = "00000000-0000-0000-0000-0000000000a1"; // report project, org O1
const PF = "00000000-0000-0000-0000-0000000000f1"; // foreign project, org O2
const T_OK = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1"; // thread of a project in O1
const T_FOREIGN = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2"; // thread of a project in O2
const T_NOACCESS = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa3"; // in O1 but creator cannot read it
const T_BOX = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa4"; // no project, mailbox in O1

type Row = Record<string, any>;

/** Minimal in-memory PostgREST-ish fake with eq/in/is/order/limit and a call log. */
function fake(tables: Record<string, Row[]>, log: any[] = []) {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      const q: any = {
        select(cols: string) { log.push({ table, cols }); return q; },
        eq(c: string, v: unknown) { log.push({ table, eq: [c, v] }); filters.push((r) => r[c] === v); return q; },
        in(c: string, v: unknown[]) { log.push({ table, in: [c, v] }); filters.push((r) => v.includes(r[c])); return q; },
        is(c: string, v: unknown) { filters.push((r) => (r[c] ?? null) === v); return q; },
        order() { return q; },
        limit() { return q; },
        maybeSingle: async () => ({ data: (tables[table] ?? []).find((r) => filters.every((f) => f(r))) ?? null, error: null }),
        then(res: any, rej: any) {
          return Promise.resolve({ data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
}

const desc = (t: string) => `REQUEST #1 (R, 2026-12-12)\nClient wording: "x"\nSource email: https://x (Forge thread ${t})`;

function world() {
  return {
    projects: [
      { id: P, name: "Proj", organization_id: "O1", deleted_at: null, project_organizations: [] },
      { id: PF, name: "Foreign", organization_id: "O2", deleted_at: null, project_organizations: [] },
    ],
    goals: [{ id: "g", project_id: P, name: "G", description: null, deleted_at: null }],
    tasks: [T_OK, T_FOREIGN, T_NOACCESS, T_BOX].map((t, i) => ({
      project_id: P, name: `#${i + 1} t`, description: desc(t), completed: false, goal_id: "g", parent_id: null, deleted_at: null,
    })),
    email_threads: [
      { id: T_OK, project_id: P, mailbox_id: "mbO1", created_at: "2026-12-01" },
      { id: T_FOREIGN, project_id: PF, mailbox_id: "mbO2", created_at: "2026-12-02" },
      { id: T_NOACCESS, project_id: P, mailbox_id: "mbPrivate", created_at: "2026-12-03" },
      { id: T_BOX, project_id: null, mailbox_id: "mbO1", created_at: "2026-12-04" },
    ],
    email_thread_projects: [],
    mailboxes: [
      { id: "mbO1", organization_id: "O1" },
      { id: "mbO2", organization_id: "O2" },
      { id: "mbPrivate", organization_id: "O1" },
    ],
    email_messages: [T_OK, T_FOREIGN, T_NOACCESS, T_BOX].map((t, i) => ({
      id: `m${i}`, thread_id: t, direction: "inbound", subject: `S${i}`, body_text: `body ${i}`, body_html: null,
      sent_at: "2026-12-12T10:00:00Z", received_at: null, created_at: "2026-12-12T10:00:00Z",
    })),
    email_participants: [],
  };
}

const canRead = (blocked: string[]) => async (_u: string, t: string) => !blocked.includes(t);

test("foreign-org thread is dropped even though a task references it", async () => {
  const r = await loadClientReport(fake(world()), P, { createdBy: "u1", canReadThread: canRead([]) });
  const subjects = r!.emails.map((e) => e.subject).sort();
  assert.ok(!subjects.includes("S1"), "foreign thread must not appear");
  assert.deepEqual(subjects, ["S0", "S2", "S3"]);
});

test("creator without mailbox access: thread dropped", async () => {
  const r = await loadClientReport(fake(world()), P, { createdBy: "u1", canReadThread: canRead([T_NOACCESS]) });
  assert.deepEqual(r!.emails.map((e) => e.subject).sort(), ["S0", "S3"]);
});

test("null creator: no emails at all, and no message queries are made", async () => {
  const log: any[] = [];
  const r = await loadClientReport(fake(world(), log), P, { createdBy: null, canReadThread: canRead([]) });
  assert.equal(r!.emails.length, 0);
  assert.ok(r!.groups[0].tasks.length > 0); // the rest of the report still renders
  assert.ok(!log.some((l) => l.table === "email_messages" || l.table === "email_threads"));
});

test("the access check is called with the link creator, and a throwing check fails closed", async () => {
  const seen: Array<[string, string]> = [];
  await loadClientReport(fake(world()), P, { createdBy: "creator-1", canReadThread: async (u, t) => { seen.push([u, t]); return true; } });
  assert.ok(seen.length > 0 && seen.every(([u]) => u === "creator-1"));
  const r = await loadClientReport(fake(world()), P, { createdBy: "u1", canReadThread: async () => { throw new Error("boom"); } });
  assert.equal(r!.emails.length, 0);
});

test("a thread shared via email_thread_projects with the report project is in scope", async () => {
  const w = world();
  w.email_threads = [{ id: T_FOREIGN, project_id: PF, mailbox_id: "mbO2", created_at: "2026-12-02" }];
  w.email_thread_projects = [{ thread_id: T_FOREIGN, project_id: P }] as any;
  const ids = await authorizeReferencedThreads(fake(w), P, [T_FOREIGN], { createdBy: "u1", canReadThread: canRead([]) });
  assert.deepEqual(ids, [T_FOREIGN]);
});

test("loader: inbound only, explicit columns without addresses", async () => {
  const log: any[] = [];
  await loadClientReport(fake(world(), log), P, { createdBy: "u1", canReadThread: canRead([]) });
  assert.ok(log.some((c) => c.table === "email_messages" && c.eq?.[0] === "direction" && c.eq?.[1] === "inbound"));
  for (const c of log.filter((x) => x.cols && x.table.startsWith("email_"))) {
    // Only the attachments array of metadata_json may be selected (it also holds addresses).
    assert.doesNotMatch(c.cols.replace("attachments:metadata_json->attachments", ""), /email_address|raw_headers|metadata_json|\*/);
  }
});
