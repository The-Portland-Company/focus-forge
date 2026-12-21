/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";

import {
  dedupeActiveRecipients,
  getProjectNotificationRecipients,
  type RecipientProfile,
  type RecipientSource,
} from "../notifications/recipients";
import {
  partitionBySuppression,
  filterSuppressedRecipients,
  type PreferenceStore,
  type SuppressionRow,
} from "../notifications/preferences";
import { buildDevnoteScopes } from "../notifications/scopes";
import {
  mintConfirmCsrf,
  openUnsubscribeToken,
  sealUnsubscribeToken,
  verifyConfirmCsrf,
} from "../notifications/unsubscribe-token";
import {
  notifyAllDevnoteCreated,
  UNAUTHENTICATED_PHRASE,
} from "../notifications/devnote-notify";
import {
  handleUnsubscribeGet,
  handleUnsubscribePost,
} from "../notifications/unsubscribe-handlers";

process.env.AGENT_APPROVAL_SECRET = "test-secret-for-unit-tests";
process.env.NEXT_PUBLIC_APP_URL = "https://forge.example.com";

const P = (id: string, email: string | null, status: string | null = "active"): RecipientProfile => ({
  id, email, status, first_name: id, last_name: "",
});

function fakeSource(opts: {
  direct: string[];
  orgs: string[];
  orgMembers: string[];
  profiles: RecipientProfile[];
}): RecipientSource {
  return {
    projectUserIds: async () => opts.direct,
    projectOrgIds: async () => opts.orgs,
    orgUserIds: async (ids) => (ids.length ? opts.orgMembers : []),
    profilesByIds: async (ids) => opts.profiles.filter((p) => ids.includes(p.id)),
  };
}

test("recipient union combines direct and org members, dedups by email, active only", async () => {
  const profiles = [
    P("a", "A@x.com"),
    P("b", "b@x.com"),
    P("a2", "a@x.com"), // same email as a, different case/profile
    P("c", "c@x.com", "pending"),
    P("d", null),
    P("e", "e@x.com"),
  ];
  const out = await getProjectNotificationRecipients(
    "proj",
    fakeSource({ direct: ["a", "b", "c"], orgs: ["o1"], orgMembers: ["a2", "d", "e", "b"], profiles }),
  );
  assert.deepEqual(out.map((r) => r.email), ["a@x.com", "b@x.com", "e@x.com"]);
});

test("recipient union skips the org half when the project has no orgs, and returns [] when nobody", async () => {
  const out = await getProjectNotificationRecipients(
    "proj",
    fakeSource({ direct: [], orgs: [], orgMembers: ["z"], profiles: [P("z", "z@x.com")] }),
  );
  assert.deepEqual(out, []);
});

test("dedupeActiveRecipients rejects non-active statuses", () => {
  assert.equal(dedupeActiveRecipients([P("a", "a@x.com", "pending"), P("b", "b@x.com", null)]).length, 0);
});

const scopes = buildDevnoteScopes({
  taskId: "t1", parentId: "par", sectionId: "sec", projectId: "proj", organizationId: "org",
});

test("buildDevnoteScopes yields the five scopes; top-level task is its own parent", () => {
  assert.deepEqual(scopes.map((s) => s.scopeType), ["type", "task_parent", "section", "project", "org"]);
  const top = buildDevnoteScopes({ taskId: "t1", projectId: "p" });
  assert.equal(top.find((s) => s.scopeType === "task_parent")?.scopeId, "t1");
  assert.equal(top.some((s) => s.scopeType === "section"), false);
});

test("each of the five scopes independently suppresses only that recipient", () => {
  const recipients = [{ email: "a@x.com" }, { email: "b@x.com" }];
  for (const s of scopes) {
    const rows: SuppressionRow[] = [{ email: "a@x.com", scope_type: s.scopeType, scope_id: s.scopeId }];
    const { send, skipped } = partitionBySuppression(recipients, scopes, rows);
    assert.deepEqual(skipped.map((r) => r.email), ["a@x.com"], s.scopeType);
    assert.deepEqual(send.map((r) => r.email), ["b@x.com"], s.scopeType);
  }
});

test("suppression for a different scope id or case-differing email behaves correctly", () => {
  const recipients = [{ email: "A@x.com" }];
  const other = partitionBySuppression(recipients, scopes, [
    { email: "a@x.com", scope_type: "project", scope_id: "some-other-project" },
  ]);
  assert.equal(other.send.length, 1);
  const same = partitionBySuppression(recipients, scopes, [
    { email: "a@x.com", scope_type: "project", scope_id: "proj" },
  ]);
  assert.equal(same.skipped.length, 1);
});

test("filterSuppressedRecipients propagates store errors (nobody mailed blind)", async () => {
  const store: PreferenceStore = {
    suppressionsFor: async () => { throw new Error("db down"); },
    suppress: async () => {},
  };
  await assert.rejects(filterSuppressedRecipients([{ email: "a@x.com" }], scopes, store), /db down/);
});

test("token seal/open round-trips, is opaque, and rejects tampering/expiry/garbage", () => {
  const payload = { email: "Person@Example.com", scopeType: "project" as const, scopeId: "proj-uuid", profileId: "prof-1" };
  const t = sealUnsubscribeToken(payload)!;
  assert.ok(t);
  assert.ok(!t.includes("example") && !t.includes("proj-uuid"));
  assert.ok(!Buffer.from(t, "base64url").toString("utf8").includes("example.com"));
  assert.deepEqual(openUnsubscribeToken(t), { ...payload, email: "person@example.com" });
  // unique per seal
  assert.notEqual(t, sealUnsubscribeToken(payload));
  // tamper
  const flipped = t.slice(0, -2) + (t.endsWith("AA") ? "BB" : "AA");
  assert.equal(openUnsubscribeToken(flipped), null);
  assert.equal(openUnsubscribeToken("short"), null);
  assert.equal(openUnsubscribeToken(undefined), null);
  // expiry
  const old = sealUnsubscribeToken(payload, new Date("2020-01-01"))!;
  assert.equal(openUnsubscribeToken(old), null);
  // wrong secret
  const prev = process.env.AGENT_APPROVAL_SECRET;
  process.env.AGENT_APPROVAL_SECRET = "different";
  assert.equal(openUnsubscribeToken(t), null);
  process.env.AGENT_APPROVAL_SECRET = prev;
});

test("confirm CSRF is bound to the token", () => {
  const a = sealUnsubscribeToken({ email: "a@x.com", scopeType: "org", scopeId: "o" })!;
  const b = sealUnsubscribeToken({ email: "a@x.com", scopeType: "org", scopeId: "o" })!;
  assert.ok(verifyConfirmCsrf(a, mintConfirmCsrf(a)));
  assert.equal(verifyConfirmCsrf(a, mintConfirmCsrf(b)), false);
  assert.equal(verifyConfirmCsrf(a, "nope"), false);
});

test("notifyAllDevnoteCreated emails unsuppressed recipients with headers, flag phrase, video and steps", async () => {
  const meta = Buffer.from(JSON.stringify({ creator_name: "Pat Reporter", unauthenticated: true })).toString("base64");
  const description =
    "It broke when I clicked save.\n\n" +
    "Proof video: https://snap-shoot-share-api.the-portland-company.workers.dev/watch/u/client1/ab12cd34.mp4 | Save fails\n" +
    "  Click Save\n  See error\n\n" +
    `[DEVNOTES_META:${meta}]`;
  const sent: any[] = [];
  const result = await notifyAllDevnoteCreated(
    {
      task: { id: "t1", name: "Save fails", description, project_id: "proj", section_id: "sec", parent_id: null },
      projectName: "Proj", organizationId: "org", organizationName: "Org",
      taskLink: "https://forge.example.com/project-proj", fallbackReporterName: "Actor",
    },
    {
      recipients: fakeSource({ direct: ["a", "b"], orgs: [], orgMembers: [], profiles: [P("a", "a@x.com"), P("b", "b@x.com")] }),
      preferences: {
        suppressionsFor: async () => [{ email: "b@x.com", scope_type: "section", scope_id: "sec" }],
        suppress: async () => {},
      },
      send: (async (m: any) => { sent.push(m); return { messageId: "m" }; }) as any,
    },
  );
  assert.deepEqual(result, { sent: 1, skipped: 1 });
  const m = sent[0];
  assert.equal(m.to, "a@x.com");
  assert.ok(m.text.includes("Pat Reporter"));
  assert.ok(m.text.includes(UNAUTHENTICATED_PHRASE));
  assert.ok(m.text.includes("It broke when I clicked save."));
  assert.ok(m.text.includes("Video: https://snap-shoot-share-api"));
  assert.ok(m.text.includes("Click Save"));
  assert.ok(!m.text.includes("DEVNOTES_META"));
  assert.match(m.headers["List-Unsubscribe"], /^<https:\/\/forge\.example\.com\/unsubscribe\/[A-Za-z0-9_-]+>$/);
  assert.equal(m.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  // five buttons, five distinct tokens, each opens to its own scope
  const urls = [...m.html.matchAll(/\/unsubscribe\/([A-Za-z0-9_-]+)"/g)].map((x: RegExpMatchArray) => x[1]);
  assert.equal(new Set(urls).size, 5);
  assert.deepEqual(
    urls.map((u: string) => openUnsubscribeToken(u)!.scopeType),
    ["type", "task_parent", "section", "project", "org"],
  );
  assert.ok(!m.html.includes("a@x.com"));
});

test("unsubscribe: GET changes nothing; POST needs csrf+origin; one-click works; writes the scope", async () => {
  const writes: any[] = [];
  const store: PreferenceStore = { suppressionsFor: async () => [], suppress: async (i) => { writes.push(i); } };
  const token = sealUnsubscribeToken({ email: "a@x.com", scopeType: "project", scopeId: "proj" })!;
  const get = handleUnsubscribeGet(token);
  assert.equal(get.status, 200);
  const html = await get.text();
  const csrf = /name="csrf" value="([a-f0-9]+)"/.exec(html)![1];
  assert.equal(writes.length, 0);
  assert.equal(handleUnsubscribeGet("garbage").status, 404);

  const mk = (body: string, headers: Record<string, string> = {}) =>
    new Request(`https://forge.example.com/unsubscribe/${token}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body,
    });
  // no origin -> rejected
  assert.equal((await handleUnsubscribePost(mk(`csrf=${csrf}`), token, store)).status, 404);
  // bad csrf -> rejected
  assert.equal((await handleUnsubscribePost(mk("csrf=bad", { origin: "https://forge.example.com" }), token, store)).status, 404);
  assert.equal(writes.length, 0);
  // good
  const ok = await handleUnsubscribePost(mk(`csrf=${csrf}`, { origin: "https://forge.example.com" }), token, store);
  assert.equal(ok.status, 200);
  assert.deepEqual(writes, [{ email: "a@x.com", scopeType: "project", scopeId: "proj", profileId: null }]);
  // one-click
  const oc = await handleUnsubscribePost(mk("List-Unsubscribe=One-Click"), token, store);
  assert.equal(oc.status, 200);
  assert.equal(writes.length, 2);
});
