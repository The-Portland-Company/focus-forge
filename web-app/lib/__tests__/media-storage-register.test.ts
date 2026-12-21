/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildStoredDoc,
  resolveStorageAccount,
  toStatus,
} from "../media-storage/config";
import {
  completeRegistration,
  RegisterInputError,
  startRegistration,
} from "../media-storage/register";
import { describeBalance } from "../media-storage/balance";

process.env.EMAIL_INBOX_SECRET_KEY ||= "test-secret-key";

function mock(body: unknown, status = 200, calls: string[] = []) {
  return {
    calls,
    opts: {
      baseUrl: "https://ac.test",
      fetchImpl: (async (url: string) => {
        calls.push(String(url));
        return new Response(JSON.stringify(body), { status });
      }) as unknown as typeof fetch,
    },
  };
}

test("token encryption round-trips and is never in plaintext or status", () => {
  const doc = buildStoredDoc({ token: "tpc_live_secret", clientId: "c1" }, {});
  assert.ok(doc.tokenCipher && !doc.tokenCipher.includes("tpc_live_secret"));
  assert.deepEqual(resolveStorageAccount(doc)?.token, "tpc_live_secret");
  const status = toStatus(doc);
  assert.equal(status.configured, true);
  assert.equal(status.clientId, "c1");
  assert.ok(!JSON.stringify(status).includes("tpc_live_secret"));
});

test("completeRegistration stores the verified token encrypted with the client link", async () => {
  const { opts } = mock({ ok: true, clientId: "client-9", token: "tpc_live_zzz" });
  const doc = await completeRegistration({ email: "A@B.co", code: "123456", name: "Acme" }, {}, opts);
  assert.equal(doc.clientId, "client-9");
  assert.equal(doc.label, "Acme");
  assert.equal(doc.provider, "snap-shoot-share");
  assert.equal(resolveStorageAccount(doc)?.token, "tpc_live_zzz");
});

test("completeRegistration validates the code before calling Account Center", async () => {
  const { opts, calls } = mock({});
  await assert.rejects(completeRegistration({ email: "a@b.co", code: "12" }, {}, opts), RegisterInputError);
  assert.equal(calls.length, 0);
});

test("startRegistration validates email and calls provision", async () => {
  const { opts, calls } = mock({ ok: true });
  await assert.rejects(startRegistration({ email: "nope" }, opts), RegisterInputError);
  await startRegistration({ email: "a@b.co" }, opts);
  assert.deepEqual(calls, ["https://ac.test/api/storage/provision"]);
});

test("label-only edit keeps clientId; hand-pasted replacement token drops it", () => {
  const prev = buildStoredDoc({ token: "tpc_live_a", clientId: "c1" }, {});
  assert.equal(buildStoredDoc({ label: "x" }, prev).clientId, "c1");
  assert.equal(buildStoredDoc({ token: "tpc_live_b" }, prev).clientId, undefined);
});

test("balance states: unregistered / unavailable / zero / funded", () => {
  const u = describeBalance({ configured: false, balanceCredits: null });
  assert.equal(u.state, "unregistered");
  assert.equal(u.canRecord, false);
  assert.equal(describeBalance({ configured: true, balanceCredits: null }).state, "unavailable");
  const z = describeBalance({ configured: true, balanceCredits: 0, balanceDollars: 0 });
  assert.equal(z.state, "zero");
  assert.equal(z.canRecord, false);
  const f = describeBalance({ configured: true, balanceCredits: 1500, balanceDollars: 15 });
  assert.equal(f.state, "funded");
  assert.equal(f.canRecord, true);
  assert.match(f.message, /1,500 credits \(\$15\.00\)/);
});

// --- H2 ledger bridge (TPC Auth side fully mocked; no live calls) ----------

import { linkLedger, mirrorBalance } from "../media-storage/ledger-bridge";

function bridgeMock(status = 201) {
  const calls: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
  return {
    calls,
    bridge: {
      baseUrl: "https://auth.test",
      fetchImpl: (async (url: string, init: RequestInit) => {
        calls.push({
          url: String(url),
          auth: (init.headers as Record<string, string>).authorization ?? null,
          body: JSON.parse(String(init.body)),
        });
        return new Response("{}", { status });
      }) as unknown as typeof fetch,
    },
  };
}

test("completeRegistration creates the mapping with the admin's token, client id and org id", async () => {
  const { opts } = mock({ ok: true, clientId: "client-9", token: "tpc_live_zzz" });
  const { calls, bridge } = bridgeMock();
  const doc = await completeRegistration(
    { email: "a@b.co", code: "123456" },
    {},
    opts,
    { orgId: "org-1", accessToken: "at_admin", bridge },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://auth.test/api/billing/storage-link");
  assert.equal(calls[0].auth, "Bearer at_admin");
  assert.deepEqual(calls[0].body, { sss_client_id: "client-9", forge_org_id: "org-1" });
  assert.equal(doc.ledgerLink?.state, "linked");
  assert.equal(doc.clientId, "client-9");
});

test("no access token: registration succeeds with a pending_sub ledger link and no call", async () => {
  const { opts } = mock({ ok: true, clientId: "client-9", token: "tpc_live_zzz" });
  const { calls, bridge } = bridgeMock();
  const doc = await completeRegistration(
    { email: "a@b.co", code: "123456" },
    {},
    opts,
    { orgId: "org-1", accessToken: null, bridge },
  );
  assert.equal(calls.length, 0);
  assert.equal(doc.clientId, "client-9");
  assert.equal(doc.ledgerLink?.state, "pending_sub");
  assert.equal(doc.ledgerLink?.pendingReason, "no_access_token");
});

test("a failing or unreachable TPC Auth never fails registration", async () => {
  const { opts } = mock({ ok: true, clientId: "client-9", token: "tpc_live_zzz" });
  const { bridge } = bridgeMock(500);
  const failed = await completeRegistration({ email: "a@b.co", code: "123456" }, {}, opts, { orgId: "o", accessToken: "t", bridge });
  assert.equal(failed.ledgerLink?.state, "pending_sub");
  assert.equal(failed.ledgerLink?.pendingReason, "link_failed");
  const thrown = await linkLedger(
    { orgId: "o", clientId: "c", accessToken: "t" },
    { baseUrl: "https://auth.test", fetchImpl: (async () => { throw new Error("net"); }) as unknown as typeof fetch },
  );
  assert.equal(thrown.state, "pending_sub");
});

test("completeRegistration without a link context behaves exactly as H1 (no ledgerLink)", async () => {
  const { opts } = mock({ ok: true, clientId: "client-9", token: "tpc_live_zzz" });
  const doc = await completeRegistration({ email: "a@b.co", code: "123456" }, {}, opts);
  assert.equal(doc.ledgerLink, undefined);
});

test("ledgerLink survives label edits but is dropped when the client changes", () => {
  const prev = buildStoredDoc(
    { token: "tpc_live_a", clientId: "c1", ledgerLink: { state: "linked", updatedAt: "t" } },
    {},
  );
  assert.equal(buildStoredDoc({ label: "x" }, prev).ledgerLink?.state, "linked");
  assert.equal(buildStoredDoc({ token: "tpc_live_b" }, prev).ledgerLink, undefined);
  assert.equal(buildStoredDoc({ token: "tpc_live_b", clientId: "c2" }, prev).ledgerLink, undefined);
});

test("mirrorBalance posts the SSS reading with the admin token; no token means no call", async () => {
  const { calls, bridge } = bridgeMock(200);
  assert.equal(await mirrorBalance({ clientId: "c1", balanceCredits: 1500, balanceDollars: 15, accessToken: "t" }, bridge), true);
  assert.equal(calls[0].url, "https://auth.test/api/billing/storage-link/mirror");
  assert.deepEqual(calls[0].body, { sss_client_id: "c1", balance_credits: 1500, balance_dollars: 15 });
  assert.equal(await mirrorBalance({ clientId: "c1", balanceCredits: 1, balanceDollars: 0.01, accessToken: null }, bridge), false);
  assert.equal(calls.length, 1);
});
