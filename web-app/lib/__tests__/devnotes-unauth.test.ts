/* eslint-env node */
// Workstream F: "User Reported — Unauthenticated" flag.
import test from "node:test";
import assert from "node:assert/strict";

import {
  clearUnauthenticatedFlag,
  completionBlocked,
  deriveUnauthenticated,
  encodeDevnotesMeta,
  isCompletionBlockedError,
  isHumanActor,
  isTaskWriteBlocked,
  reconcileMetaOnUpdate,
  resolveCreateAssignee,
  stampUnauthenticated,
  UnauthenticatedCompletionBlockedError,
} from "../devnotes-unauth";
import {
  isUnauthenticatedMeta,
  isUnauthenticatedTask,
  parseDevnotesMetaObject,
  UNAUTHENTICATED_LABEL,
} from "../devnotes-unauth-shared";
import { UNAUTHENTICATED_PHRASE } from "../notifications/devnote-notify";
import { SupabaseAdapter } from "../db/supabase-adapter";

const headers = (h: Record<string, string> = {}) => ({
  get: (n: string) => h[n.toLowerCase()] ?? null,
});
const tok = (m: Record<string, unknown>) => encodeDevnotesMeta(m);

test("label matches the phrase Workstream G renders in the email", () => {
  assert.equal(UNAUTHENTICATED_LABEL, UNAUTHENTICATED_PHRASE);
});

test("derivation: anonymous header => unauthenticated", () => {
  const t = tok({ creator_email: "a@b.co" });
  assert.equal(
    deriveUnauthenticated({
      headers: headers({ "x-devnotes-reporter-auth": "anonymous" }),
      metaToken: t,
    }),
    true,
  );
});

test("derivation: no creator_email (fail closed) => unauthenticated", () => {
  assert.equal(
    deriveUnauthenticated({ headers: headers(), metaToken: tok({ creator_name: "x" }) }),
    true,
  );
  assert.equal(
    deriveUnauthenticated({ headers: headers(), metaToken: tok({ creator_email: "  " }) }),
    true,
  );
});

test("derivation: verified reporter email and no header => NOT flagged", () => {
  assert.equal(
    deriveUnauthenticated({
      headers: headers(),
      metaToken: tok({ creator_email: "user@example.com" }),
    }),
    false,
  );
});

test("a client-supplied unauthenticated field is never trusted", () => {
  // client claims unauthenticated:false while anonymous header is present
  const lie = tok({ creator_email: "a@b.co", unauthenticated: false });
  assert.equal(
    deriveUnauthenticated({
      headers: headers({ "x-devnotes-reporter-auth": "anonymous" }),
      metaToken: lie,
    }),
    true,
  );
  // client claims unauthenticated:true on an authed submission: stamped away
  const forged = tok({ creator_email: "u@x.co", unauthenticated: true });
  const stamped = stampUnauthenticated(forged, false);
  assert.equal(isUnauthenticatedMeta(stamped), false);
  const flagged = stampUnauthenticated(lie, true);
  assert.equal(parseDevnotesMetaObject(flagged)?.unauthenticated, true);
  assert.equal(parseDevnotesMetaObject(flagged)?.creator_email, "a@b.co");
});

test("stamp keeps surrounding text and other meta fields", () => {
  const stamped = stampUnauthenticated(tok({ report_url: "https://x", n: 1 }), true)!;
  const m = parseDevnotesMetaObject(stamped)!;
  assert.equal(m.report_url, "https://x");
  assert.equal(m.unauthenticated, true);
});

test("reconcile: update cannot set or clear the stored flag", () => {
  const stored = tok({ creator_email: "a@b.co", unauthenticated: true });
  // attempt to clear
  const attemptClear = reconcileMetaOnUpdate(tok({ unauthenticated: false }), stored)!;
  assert.equal(isUnauthenticatedMeta(attemptClear), true);
  // attempt to wipe meta
  assert.equal(reconcileMetaOnUpdate(null, stored), stored);
  assert.equal(reconcileMetaOnUpdate("junk", stored), stored);
  // attempt to set on an unflagged task
  const clean = tok({ creator_email: "u@x.co" });
  assert.equal(isUnauthenticatedMeta(reconcileMetaOnUpdate(tok({ unauthenticated: true }), clean)), false);
  assert.equal(reconcileMetaOnUpdate(undefined, stored), undefined);
});

test("clearUnauthenticatedFlag removes the flag and records who/when", () => {
  const stored = tok({ creator_email: "a@b.co", unauthenticated: true });
  const cleared = clearUnauthenticatedFlag(stored, "user-1", new Date("2026-12-21T00:00:00Z"));
  const m = parseDevnotesMetaObject(cleared)!;
  assert.equal(m.unauthenticated, undefined);
  assert.equal(m.unauthenticated_cleared_by, "user-1");
  assert.equal(m.unauthenticated_cleared_at, "2026-12-21T00:00:00.000Z");
  // audit trail survives later meta rewrites
  const again = reconcileMetaOnUpdate(tok({ creator_email: "a@b.co" }), cleared)!;
  assert.equal(parseDevnotesMetaObject(again)!.unauthenticated_cleared_by, "user-1");
});

test("completionBlocked only when completing a flagged task", () => {
  const flagged = tok({ unauthenticated: true });
  assert.equal(completionBlocked({ completing: true, existingMeta: flagged }), true);
  assert.equal(completionBlocked({ completing: false, existingMeta: flagged }), false);
  assert.equal(completionBlocked({ completing: true, existingMeta: tok({}) }), false);
  assert.equal(completionBlocked({ completing: true, existingMeta: null }), false);
});

test("isHumanActor: session/cookie yes; PAT and unlisted TPC no", () => {
  assert.equal(isHumanActor({ authKind: "jwt" }), true);
  assert.equal(isHumanActor({ authKind: "cookie" }), true);
  assert.equal(isHumanActor({ authKind: "pat" }), false);
  assert.equal(isHumanActor({ authKind: "tpc", tpcClientId: "agent" }), false);
  assert.equal(isHumanActor({}), false);
  process.env.FORGE_HUMAN_TPC_CLIENT_IDS = "forge-ios, other";
  try {
    assert.equal(isHumanActor({ authKind: "tpc", tpcClientId: "forge-ios" }), true);
  } finally {
    delete process.env.FORGE_HUMAN_TPC_CLIENT_IDS;
  }
});

test("isUnauthenticatedTask reads camelCase and snake_case task shapes", () => {
  const t = tok({ unauthenticated: true });
  assert.equal(isUnauthenticatedTask({ devnotesMeta: t }), true);
  assert.equal(isUnauthenticatedTask({ devnotes_meta: t }), true);
  assert.equal(isUnauthenticatedTask({ devnotesMeta: tok({}) }), false);
  assert.equal(isUnauthenticatedTask(null), false);
  assert.equal(isUnauthenticatedTask({ devnotesMeta: "[DEVNOTES_META:!!!]" }), false);
});

// ---- adapter-level behaviour (the single choke point for API + MCP writes) ----

function fakeSupabase(store: { meta: string | null; completed?: boolean }) {
  const writes: any[] = [];
  const inserts: any[] = [];
  const client = {
    writes,
    inserts,
    from(_table: string) {
      let mode: "select" | "update" | "insert" = "select";
      let payload: any;
      const chain: any = {
        select() {
          return chain;
        },
        eq() {
          return chain;
        },
        update(p: any) {
          mode = "update";
          payload = p;
          return chain;
        },
        insert(p: any) {
          mode = "insert";
          payload = p;
          return chain;
        },
        async maybeSingle() {
          return { data: { devnotes_meta: store.meta, completed: store.completed ?? false } };
        },
        async single() {
          if (mode === "insert") {
            inserts.push(payload);
            return { data: { id: "new-task", ...payload }, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve: any) {
          if (mode === "update") {
            writes.push(payload);
            if ("devnotes_meta" in payload) store.meta = payload.devnotes_meta;
            if ("completed" in payload) store.completed = payload.completed;
          }
          resolve({ data: null, error: null });
        },
      };
      return chain;
    },
  };
  return client;
}

class TestAdapter extends SupabaseAdapter {
  async getTask(id: string) {
    return { id } as any;
  }
}

test("adapter.createTask: flag set only from the server opt, never the meta", async () => {
  const forged = tok({ creator_email: "u@x.co", unauthenticated: true });
  const sbA = fakeSupabase({ meta: null });
  await new TestAdapter(sbA, "u1").createTask({ name: "n", devnotes_meta: forged });
  assert.equal(isUnauthenticatedMeta(sbA.inserts[0].devnotes_meta), false);

  const sbB = fakeSupabase({ meta: null });
  await new TestAdapter(sbB, "u1").createTask(
    { name: "n", devnotes_meta: tok({ creator_email: "u@x.co" }) },
    { unauthenticated: true },
  );
  assert.equal(isUnauthenticatedMeta(sbB.inserts[0].devnotes_meta), true);
});

test("adapter.updateTask: flagged task cannot be completed (API + MCP path)", async () => {
  const store = { meta: tok({ unauthenticated: true }), completed: false };
  const sb = fakeSupabase(store);
  const adapter = new TestAdapter(sb, "u1");
  await assert.rejects(
    () => adapter.updateTask("t1", { completed: true }),
    (e: unknown) => {
      assert.ok(e instanceof UnauthenticatedCompletionBlockedError);
      assert.ok(isCompletionBlockedError(e));
      assert.match((e as Error).message, /User Reported — Unauthenticated/);
      return true;
    },
  );
  assert.equal(sb.writes.length, 0);
  // non-completion edits still work
  await adapter.updateTask("t1", { name: "renamed" });
  assert.equal(sb.writes.length, 1);
});

test("adapter.updateTask: cannot clear via meta; human clear then completion succeeds", async () => {
  const store = { meta: tok({ creator_email: "a@b.co", unauthenticated: true }), completed: false };
  const sb = fakeSupabase(store);
  const adapter = new TestAdapter(sb, "u1");

  await adapter.updateTask("t1", { devnotes_meta: tok({ unauthenticated: false }) });
  assert.equal(isUnauthenticatedMeta(store.meta), true);

  // clearing and completing in one request is still refused
  await assert.rejects(() =>
    adapter.updateTask("t1", { completed: true }, { clearUnauthenticatedBy: "human-1" }),
  );
  assert.equal(isUnauthenticatedMeta(store.meta), true);

  await adapter.updateTask("t1", {}, { clearUnauthenticatedBy: "human-1" });
  assert.equal(isUnauthenticatedMeta(store.meta), false);
  assert.equal(parseDevnotesMetaObject(store.meta)!.unauthenticated_cleared_by, "human-1");

  await adapter.updateTask("t1", { completed: true });
  assert.equal(store.completed, true);
});

// ---- fail-closed + share-link / legacy sync guard ----

const lookupClient = (result: { data?: any; error?: any } | "throw") => ({
  from: () => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => {
          if (result === "throw") throw new Error("boom");
          return { data: result.data ?? null, error: result.error ?? null };
        },
      }),
    }),
  }),
});

test("isTaskWriteBlocked (share link / sync): flagged completion is blocked", async () => {
  const flagged = lookupClient({ data: { devnotes_meta: tok({ unauthenticated: true }) } });
  assert.equal(await isTaskWriteBlocked(flagged, "t", { completing: true }), true);
  // un-completing / renaming a flagged task is allowed
  assert.equal(await isTaskWriteBlocked(flagged, "t", { completing: false }), false);
  // changing the meta of a flagged task (could clear the flag) is blocked
  assert.equal(await isTaskWriteBlocked(flagged, "t", { completing: false, touchesMeta: true }), true);
  const clean = lookupClient({ data: { devnotes_meta: tok({ creator_email: "a@b.co" }) } });
  assert.equal(await isTaskWriteBlocked(clean, "t", { completing: true }), false);
  assert.equal(await isTaskWriteBlocked(lookupClient({ data: { devnotes_meta: null } }), "t", { completing: true }), false);
});

test("isTaskWriteBlocked fails closed on lookup error, throw, or missing row", async () => {
  assert.equal(await isTaskWriteBlocked(lookupClient({ error: { message: "x" } }), "t", { completing: true }), true);
  assert.equal(await isTaskWriteBlocked(lookupClient("throw"), "t", { completing: true }), true);
  assert.equal(await isTaskWriteBlocked(lookupClient({ data: null }), "t", { completing: true }), true);
});

test("adapter.updateTask fails closed when the meta lookup errors or finds no row", async () => {
  const errClient = {
    writes: [] as any[],
    from() {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        update: (p: any) => {
          errClient.writes.push(p);
          return chain;
        },
        maybeSingle: async () => ({ data: null, error: { message: "db down" } }),
        then: (r: any) => r({ data: null, error: null }),
      };
      return chain;
    },
  };
  await assert.rejects(
    () => new TestAdapter(errClient, "u1").updateTask("t1", { completed: true }),
    (e: unknown) => isCompletionBlockedError(e),
  );
  assert.equal(errClient.writes.length, 0);

  const noRowClient: any = {
    writes: [],
    from() {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        update: (p: any) => (noRowClient.writes.push(p), chain),
        maybeSingle: async () => ({ data: null, error: null }),
        then: (r: any) => r({ data: null, error: null }),
      };
      return chain;
    },
  };
  await assert.rejects(
    () => new TestAdapter(noRowClient, "u1").updateTask("t1", { completed: true }),
    (e: unknown) => isCompletionBlockedError(e),
  );
  assert.equal(noRowClient.writes.length, 0);
});

test("assignee: unauthenticated report stays unassigned; normal task keeps its default", () => {
  const defaultAssignee = "prime-agent";
  // unauthenticated, nothing requested -> null (no default)
  assert.equal(resolveCreateAssignee({ requested: undefined, unauthenticated: true, defaultAssignee }), null);
  // unauthenticated, explicit null -> null
  assert.equal(resolveCreateAssignee({ requested: null, unauthenticated: true, defaultAssignee }), null);
  // unauthenticated, caller tries to assign someone -> still null
  assert.equal(resolveCreateAssignee({ requested: "user-9", unauthenticated: true, defaultAssignee }), null);
  // normal task: default unchanged, explicit value and explicit null honored
  assert.equal(resolveCreateAssignee({ requested: undefined, unauthenticated: false, defaultAssignee }), "prime-agent");
  assert.equal(resolveCreateAssignee({ requested: "user-9", unauthenticated: false, defaultAssignee }), "user-9");
  assert.equal(resolveCreateAssignee({ requested: null, unauthenticated: false, defaultAssignee }), null);
});

test("adapter.createTask keeps assigned_to null for an unauthenticated report", async () => {
  const sb = fakeSupabase({ meta: null });
  await new TestAdapter(sb, "pat-owner").createTask(
    {
      name: "n",
      devnotes_meta: tok({ creator_name: "anon" }),
      assigned_to: resolveCreateAssignee({ requested: undefined, unauthenticated: true, defaultAssignee: "prime-agent" }),
    },
    { unauthenticated: true },
  );
  assert.equal(sb.inserts[0].assigned_to, null);
});
