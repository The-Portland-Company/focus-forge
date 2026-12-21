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
