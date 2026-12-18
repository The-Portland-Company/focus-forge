/* eslint-env node */
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

process.env.NEXT_PUBLIC_SUPABASE_URL ||= "https://stub.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= "stub-anon-key";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "stub-service-role-key";

let middleware: (request: NextRequest) => Promise<Response>;
before(async () => {
  ({ middleware } = await import("@/middleware"));
});

const call = (path: string) => middleware(new NextRequest(`https://forge.test${path}`));

test("/report/<token> bypasses the session gate without app-wide headers", async () => {
  const res = await call("/report/" + "a".repeat(43));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("location"), null);
  // The route owns the CSP; middleware must not overwrite it.
  assert.equal(res.headers.get("content-security-policy"), null);
});

test("prefix stays '/report/': /report, /reports and /reportX remain behind login", async () => {
  for (const p of ["/report", "/reports", "/reportX", "/report-x/abc", "/reports/abc"]) {
    const res = await call(p);
    assert.equal(res.status, 307, p);
    assert.match(res.headers.get("location") ?? "", /\/auth\/login/, p);
  }
});

test("unknown sub-paths under /report/ get the hardened 404, not a redirect or a bypass", async () => {
  for (const p of ["/report/a/b", "/report/a/b/c", "/report//x/y"]) {
    const res = await call(p);
    assert.equal(res.status, 404, p);
    assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    assert.match(res.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  }
});

test("POST on the exact report path reaches the route (approval toggle) without app-wide headers", async () => {
  const res = await middleware(new NextRequest(`https://forge.test/report/${"a".repeat(43)}`, { method: "POST" }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("location"), null);
  assert.equal(res.headers.get("content-security-policy"), null);
});

test("only GET and the exact-path POST pass: other verbs, and any verb on deeper paths (incl. the retired unlock path), get the hardened 404", async () => {
  const token = "a".repeat(43);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    for (const p of [`/report/${token}`, `/report/${token}/unlock`]) {
      if (method === "POST" && p === `/report/${token}`) continue;
      const res = await middleware(new NextRequest(`https://forge.test${p}`, { method }));
      assert.equal(res.status, 404, `${method} ${p}`);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      assert.match(res.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
    }
  }
});
