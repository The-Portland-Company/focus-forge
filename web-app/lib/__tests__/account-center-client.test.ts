/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import {
  AccountCenterError,
  getAccountCenterBaseUrl,
  getAccountCenterTopUpUrl,
  getAccountSummary,
  requestProvisionCode,
  verifyProvisionCode,
} from "../account-center/client";

type Call = { url: string; init: RequestInit };

function mockFetch(status: number, body: unknown, calls: Call[] = []) {
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const BASE = "https://ac.test";

test("base url defaults, honors env, strips trailing slash", () => {
  assert.equal(getAccountCenterBaseUrl({}), "https://myaccount.theportlandcompany.com");
  assert.equal(getAccountCenterBaseUrl({ ACCOUNT_CENTER_BASE_URL: "https://x.test//" }), "https://x.test");
  assert.equal(getAccountCenterTopUpUrl({ ACCOUNT_CENTER_BASE_URL: "https://x.test" }), "https://x.test/storage");
});

test("requestProvisionCode posts email + SSS appId", async () => {
  const { fn, calls } = mockFetch(200, { ok: true, pending: true });
  await requestProvisionCode("a@b.co", { baseUrl: BASE, fetchImpl: fn });
  assert.equal(calls[0].url, `${BASE}/api/storage/provision`);
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { email: "a@b.co", appId: "snap-shoot-share" });
});

test("verifyProvisionCode returns clientId + token", async () => {
  const { fn, calls } = mockFetch(200, { ok: true, clientId: "c1", token: "tpc_live_abc" });
  const r = await verifyProvisionCode({ email: "a@b.co", code: "123456", name: "Acme" }, { baseUrl: BASE, fetchImpl: fn });
  assert.deepEqual(r, { clientId: "c1", token: "tpc_live_abc" });
  assert.equal(calls[0].url, `${BASE}/api/storage/provision/verify`);
  assert.equal(JSON.parse(String(calls[0].init.body)).code, "123456");
});

test("verifyProvisionCode surfaces Account Center error message and status", async () => {
  const { fn } = mockFetch(401, { error: "That code is wrong or expired." });
  await assert.rejects(
    verifyProvisionCode({ email: "a@b.co", code: "000000" }, { baseUrl: BASE, fetchImpl: fn }),
    (e: unknown) => e instanceof AccountCenterError && e.status === 401 && /wrong or expired/.test(e.message),
  );
});

test("verifyProvisionCode rejects a response without a token", async () => {
  const { fn } = mockFetch(200, { ok: true, clientId: "c1" });
  await assert.rejects(verifyProvisionCode({ email: "a@b.co", code: "123456" }, { baseUrl: BASE, fetchImpl: fn }));
});

test("getAccountSummary sends Bearer token and parses balance", async () => {
  const { fn, calls } = mockFetch(200, { balanceCredits: 500, balanceDollars: 5, email: "a@b.co", card: { brand: "visa", last4: "4242" } });
  const s = await getAccountSummary("tpc_live_abc", { baseUrl: BASE, fetchImpl: fn });
  assert.equal(calls[0].url, `${BASE}/api/storage/account`);
  assert.deepEqual(calls[0].init.headers, { Authorization: "Bearer tpc_live_abc" });
  assert.equal(s.balanceCredits, 500);
  assert.equal(s.balanceDollars, 5);
  assert.equal(s.card?.last4, "4242");
});

test("network failure becomes a 502 AccountCenterError", async () => {
  const fn = (async () => {
    throw new Error("down");
  }) as unknown as typeof fetch;
  await assert.rejects(
    getAccountSummary("t", { baseUrl: BASE, fetchImpl: fn }),
    (e: unknown) => e instanceof AccountCenterError && e.status === 502,
  );
});
