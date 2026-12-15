/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { clientIpFromHeaders } from "../client-report/client-ip";

const h = (o: Record<string, string>) => new Headers(o);

test("prefers cf-connecting-ip", () => {
  assert.equal(clientIpFromHeaders(h({ "cf-connecting-ip": "1.1.1.1", "x-forwarded-for": "9.9.9.9, 2.2.2.2" })), "1.1.1.1");
});
test("uses the LAST x-forwarded-for entry, never the client-controlled first", () => {
  assert.equal(clientIpFromHeaders(h({ "x-forwarded-for": "6.6.6.6, 7.7.7.7, 3.3.3.3" })), "3.3.3.3");
});
test("no header means no key, so no shared bucket", () => {
  assert.equal(clientIpFromHeaders(h({})), null);
  assert.equal(clientIpFromHeaders(h({ "x-forwarded-for": " , " })), null);
});
