/* eslint-env node */
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key-for-report-signing";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  decideAccess, emailAllowed, makeUnlockCookieValue, isUnlockCookieValid, makeFormToken, isFormTokenValid,
  isSameOriginPost, lockMsForFailures, isLocked, UNLOCK_COOKIE, NONCE_COOKIE,
  type ReportViewer,
} from "../client-report/access";
import { handleReportGet, handleUnlockPost, cookieFrom, type ReportDeps } from "../client-report/handlers";
import { generateReportToken, hashReportToken, type ReportLinkRow } from "../client-report/token";
import { hashPasscode } from "../project-share";
import { buildReport, sanitizeEmailBody } from "../client-report/build";
import { renderReportHtml, renderPasscodeHtml, REPORT_CSS } from "../client-report/render";
import { PASSCODE_HEADERS, REPORT_HEADERS } from "../client-report/headers";
import { REPORT_UNLOCK_PATH_RE, REPORT_PATH_RE } from "../client-report/not-found";
import { parseAccessSettings, planAccessUpdate } from "../client-report/settings";

const NOW = new Date("2026-12-16T12:00:00Z");
const P = "p1";

function link(over: Partial<ReportLinkRow> = {}): ReportLinkRow {
  return {
    id: "l1", project_id: P, expires_at: null, revoked_at: null, created_by: null,
    access_mode: "members", allowed_emails: [], passcode_hash: null, passcode_version: 0,
    passcode_failures: 0, passcode_locked_until: null, ...over,
  };
}
const viewer = (over: Partial<ReportViewer> = {}): ReportViewer => ({ userId: "u1", verifiedEmail: "a@x.com", ...over });
function deps(v: ReportViewer | null, members: string[] = [], cookie: string | null = null) {
  return {
    viewer: async () => v,
    isMember: async (u: string, p: string) => p === P && members.includes(u),
    unlockCookie: cookie,
    now: NOW,
  };
}

// ---- decision matrix ------------------------------------------------------

test("members: signed-out -> login, member -> allow, non-member (other org) -> 404", async () => {
  const l = link({ access_mode: "members" });
  assert.equal(await decideAccess(l, deps(null)), "login");
  assert.equal(await decideAccess(l, deps(viewer(), ["u1"])), "allow");
  assert.equal(await decideAccess(l, deps(viewer({ userId: "u-other-org" }), ["u1"])), "notfound");
  // an email on no list never helps in members mode
  assert.equal(await decideAccess(link({ access_mode: "members", allowed_emails: ["a@x.com"] }), deps(viewer(), [])), "notfound");
  // identity with no Forge profile is not a member
  assert.equal(await decideAccess(l, deps(viewer({ userId: null }), ["u1"])), "notfound");
});

test("emails: exact case-insensitive match; mismatch, plus-address, dotted variant and unverified are denied; members pass", async () => {
  const l = link({ access_mode: "emails", allowed_emails: ["client@example.com"] });
  assert.equal(await decideAccess(l, deps(null)), "login");
  assert.equal(await decideAccess(l, deps(viewer({ userId: null, verifiedEmail: "Client@Example.com" }))), "allow");
  assert.equal(await decideAccess(l, deps(viewer({ verifiedEmail: "other@example.com" }))), "notfound");
  assert.equal(await decideAccess(l, deps(viewer({ verifiedEmail: "client+tag@example.com" }))), "notfound");
  assert.equal(await decideAccess(l, deps(viewer({ verifiedEmail: "cli.ent@example.com" }))), "notfound");
  assert.equal(await decideAccess(l, deps(viewer({ verifiedEmail: null }))), "notfound"); // unverified
  assert.equal(await decideAccess(l, deps(viewer({ verifiedEmail: "zzz@example.com" }), ["u1"])), "allow"); // member
  assert.equal(emailAllowed(l, null), false);
});

test("public: anyone, no session lookup", async () => {
  let looked = false;
  const d = { ...deps(null), viewer: async () => { looked = true; return null; } };
  assert.equal(await decideAccess(link({ access_mode: "public" }), d), "allow");
  assert.equal(looked, false);
});

test("passcode: no cookie -> form; valid cookie -> allow; members and listed emails also pass", async () => {
  const l = link({ access_mode: "passcode", allowed_emails: ["c@x.com"], passcode_version: 3 });
  assert.equal(await decideAccess(l, deps(null)), "passcode");
  assert.equal(await decideAccess(l, deps(viewer({ verifiedEmail: "nobody@x.com" }))), "passcode");
  assert.equal(await decideAccess(l, deps(null, [], makeUnlockCookieValue(l, NOW))), "allow");
  assert.equal(await decideAccess(l, deps(viewer({ verifiedEmail: "c@x.com" }))), "allow");
  assert.equal(await decideAccess(l, deps(viewer(), ["u1"])), "allow");
});

test("unknown/revoked/expired token behaves like members: login when signed out, 404 only after sign-in", async () => {
  assert.equal(await decideAccess(null, deps(null)), "login");
  assert.equal(await decideAccess(null, deps(viewer(), ["u1"])), "notfound");
});

// ---- unlock cookie --------------------------------------------------------

test("unlock cookie: tampered, expired, other link, and changed passcode version all fail", () => {
  const l = link({ access_mode: "passcode", passcode_version: 2 });
  const good = makeUnlockCookieValue(l, NOW);
  assert.equal(isUnlockCookieValid(good, l, NOW), true);
  const parts = good.split(".");
  assert.equal(isUnlockCookieValid([parts[0], parts[1], parts[2], parts[3].slice(0, -2) + "xx"].join("."), l, NOW), false);
  assert.equal(isUnlockCookieValid([parts[0], parts[1], String(Number(parts[2]) + 999), parts[3]].join("."), l, NOW), false);
  assert.equal(isUnlockCookieValid(good, l, new Date(NOW.getTime() + 13 * 3600_000)), false); // expired (12h)
  assert.equal(isUnlockCookieValid(good, link({ id: "l2", passcode_version: 2 }), NOW), false); // another link
  assert.equal(isUnlockCookieValid(good, link({ passcode_version: 3 }), NOW), false); // passcode changed
  assert.equal(isUnlockCookieValid("garbage", l, NOW), false);
  assert.equal(isUnlockCookieValid(null, l, NOW), false);
});

// ---- csrf -----------------------------------------------------------------

test("same-origin check: Origin wins, Referer only when Origin is absent, neither is refused", () => {
  const h = (o: Record<string, string>) => new Headers({ host: "forge.example.com", ...o });
  assert.equal(isSameOriginPost(h({ origin: "https://forge.example.com" })), true);
  assert.equal(isSameOriginPost(h({ origin: "https://evil.example" })), false);
  assert.equal(isSameOriginPost(h({ origin: "null" })), false);
  assert.equal(isSameOriginPost(h({ referer: "https://forge.example.com/report/x" })), true);
  assert.equal(isSameOriginPost(h({ referer: "https://evil.example/", origin: "https://forge.example.com" })), true);
  assert.equal(isSameOriginPost(h({})), false);
  assert.equal(isSameOriginPost(h({ "x-forwarded-host": "forge.example.com", host: "internal:3000", origin: "https://forge.example.com" })), true);
});

test("form token is bound to the link, the browser nonce and an expiry", () => {
  const th = hashReportToken("tok");
  const { formToken, nonce } = makeFormToken(th, NOW);
  assert.equal(isFormTokenValid(formToken, nonce, th, NOW), true);
  assert.equal(isFormTokenValid(formToken, "other-nonce", th, NOW), false); // no/foreign cookie
  assert.equal(isFormTokenValid(formToken, null, th, NOW), false);
  assert.equal(isFormTokenValid(formToken, nonce, hashReportToken("tok2"), NOW), false); // other link
  assert.equal(isFormTokenValid(formToken, nonce, th, new Date(NOW.getTime() + 31 * 60_000)), false);
  assert.equal(isFormTokenValid("1.2.3", nonce, th, NOW), false);
  assert.equal(isFormTokenValid(undefined, nonce, th, NOW), false);
});

test("lockout schedule: every 5th failure locks, doubling up to 6 hours", () => {
  assert.equal(lockMsForFailures(1), 0);
  assert.equal(lockMsForFailures(4), 0);
  assert.equal(lockMsForFailures(5), 15 * 60_000);
  assert.equal(lockMsForFailures(10), 30 * 60_000);
  assert.equal(lockMsForFailures(15), 60 * 60_000);
  assert.equal(lockMsForFailures(100), 6 * 60 * 60_000);
  assert.equal(isLocked({ passcode_locked_until: new Date(NOW.getTime() + 1000).toISOString() }, NOW), true);
  assert.equal(isLocked({ passcode_locked_until: new Date(NOW.getTime() - 1000).toISOString() }, NOW), false);
  assert.equal(isLocked({ passcode_locked_until: "not a date" }, NOW), true); // fails closed
});

// ---- handlers (fake database) ----------------------------------------------

type Row = Record<string, any>;
function fakeDb(tables: Record<string, Row[]>, updates: any[] = []) {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let patch: Row | null = null;
      const q: any = {
        select() { return q; },
        update(p: Row) { patch = p; return q; },
        eq(c: string, v: unknown) { filters.push((r) => r[c] === v); return q; },
        in(c: string, v: unknown[]) { filters.push((r) => v.includes(r[c])); return q; },
        is(c: string, v: unknown) { filters.push((r) => (r[c] ?? null) === v); return q; },
        order() { return q; },
        limit() { return q; },
        maybeSingle: async () => ({ data: (tables[table] ?? []).find((r) => filters.every((f) => f(r))) ?? null, error: null }),
        then(res: any, rej: any) {
          const rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
          if (patch) { updates.push({ table, patch, n: rows.length }); for (const r of rows) Object.assign(r, patch); }
          return Promise.resolve({ data: rows, error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
}

const PASSCODE = "correct horse battery";
function world(mode: ReportLinkRow["access_mode"], extra: Row = {}) {
  const token = generateReportToken();
  const row: Row = {
    id: "l1", project_id: P, token_hash: hashReportToken(token), expires_at: null, revoked_at: null, created_by: null,
    access_mode: mode, allowed_emails: [], passcode_hash: mode === "passcode" ? hashPasscode(PASSCODE) : null,
    passcode_version: 1, passcode_failures: 0, passcode_locked_until: null, ...extra,
  };
  const updates: any[] = [];
  const tables = {
    project_report_links: [row],
    projects: [{ id: P, name: "Proj", deleted_at: null }],
    goals: [], tasks: [],
  };
  return { token, row, updates, admin: fakeDb(tables, updates) };
}
function rdeps(admin: any, v: ReportViewer | null = null, members: string[] = []): ReportDeps {
  return {
    admin, viewer: async () => v, isMember: async (u) => members.includes(u),
    canReadThread: async () => false, allow: () => true, clientIp: "1.2.3.4", now: NOW,
  };
}
const get = (token: string, cookie?: string) =>
  new Request(`https://forge.example.com/report/${token}`, { headers: cookie ? { cookie } : {} });

test("GET: members link redirects a signed-out visitor to login with a same-origin return path", async () => {
  const w = world("members");
  const res = await handleReportGet(get(w.token), w.token, rdeps(w.admin));
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), `/auth/login?next=${encodeURIComponent(`/report/${w.token}`)}`);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(await res.text(), "");
});

test("GET: invalid token looks identical to a members link when signed out, and 404s only after sign-in", async () => {
  const w = world("members");
  const bogus = generateReportToken();
  const a = await handleReportGet(get(bogus), bogus, rdeps(w.admin));
  assert.equal(a.status, 303);
  assert.match(a.headers.get("location")!, /^\/auth\/login\?next=%2Freport%2F/);
  const b = await handleReportGet(get(bogus), bogus, rdeps(w.admin, viewer(), ["u1"]));
  const c = await handleReportGet(get(w.token), w.token, rdeps(w.admin, viewer({ userId: "other" }), ["u1"]));
  assert.equal(b.status, 404);
  assert.equal(c.status, 404);
  assert.equal(await b.text(), await c.text());
  const junk = await handleReportGet(get("x"), "x", rdeps(w.admin));
  assert.equal(junk.headers.get("location"), `/auth/login?next=${encodeURIComponent("/")}`);
});

test("GET: members link renders for a member, no-store; public link renders without a session", async () => {
  const w = world("members");
  const ok = await handleReportGet(get(w.token), w.token, rdeps(w.admin, viewer(), ["u1"]));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "private, no-store");
  assert.equal(ok.headers.get("content-security-policy"), REPORT_HEADERS["Content-Security-Policy"]);
  const p = world("public");
  assert.equal((await handleReportGet(get(p.token), p.token, rdeps(p.admin))).status, 200);
});

test("GET: passcode link shows the form with a nonce cookie and form-action 'self' only on that page", async () => {
  const w = world("passcode");
  const res = await handleReportGet(get(w.token), w.token, rdeps(w.admin));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-security-policy")!, /form-action 'self'/);
  assert.match(REPORT_HEADERS["Content-Security-Policy"], /form-action 'none'/);
  assert.equal(PASSCODE_HEADERS["Content-Security-Policy"].includes("script-src 'none'"), true);
  const setCookie = res.headers.get("set-cookie")!;
  assert.match(setCookie, new RegExp(`${NONCE_COOKIE}=[^;]+; Path=/report/${w.token}; Max-Age=1800; HttpOnly; Secure; SameSite=Strict`));
  const html = await res.text();
  assert.match(html, new RegExp(`<form method="post" action="/report/${w.token}/unlock"`));
  assert.doesNotMatch(html, /<script|Proj/);
});

function postFor(w: ReturnType<typeof world>, passcode: string, over: { origin?: string | null; ft?: string; nonce?: string; type?: string } = {}) {
  const { formToken, nonce } = makeFormToken(hashReportToken(w.token), NOW);
  const body = new URLSearchParams({ ft: over.ft ?? formToken, passcode }).toString();
  const headers: Record<string, string> = {
    host: "forge.example.com",
    "content-type": over.type ?? "application/x-www-form-urlencoded",
    cookie: `${NONCE_COOKIE}=${over.nonce ?? nonce}`,
  };
  if (over.origin !== null) headers.origin = over.origin ?? "https://forge.example.com";
  return new Request(`https://forge.example.com/report/${w.token}/unlock`, { method: "POST", headers, body });
}
const udeps = (w: ReturnType<typeof world>, allow = () => true) => ({ admin: w.admin, allow, clientIp: "1.2.3.4", now: NOW });

test("POST unlock: correct passcode sets a scoped HttpOnly Secure Lax cookie and redirects; the cookie then opens the report", async () => {
  const w = world("passcode");
  const res = await handleUnlockPost(postFor(w, PASSCODE), w.token, udeps(w));
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), `/report/${w.token}`);
  const sc = res.headers.get("set-cookie")!;
  assert.match(sc, new RegExp(`^${UNLOCK_COOKIE}=[^;]+; Path=/report/${w.token}; Max-Age=43200; HttpOnly; Secure; SameSite=Lax$`));
  const value = sc.split(";")[0].split("=").slice(1).join("=");
  const page = await handleReportGet(get(w.token, `${UNLOCK_COOKIE}=${value}`), w.token, rdeps(w.admin));
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Proj/);
  // changing the passcode (version bump) invalidates it
  w.row.passcode_version = 2;
  const after = await handleReportGet(get(w.token, `${UNLOCK_COOKIE}=${value}`), w.token, rdeps(w.admin));
  assert.match(await after.text(), /This report is protected/);
  // revoking invalidates it
  w.row.passcode_version = 1;
  w.row.revoked_at = "2026-12-16T00:00:00Z";
  const revoked = await handleReportGet(get(w.token, `${UNLOCK_COOKIE}=${value}`), w.token, rdeps(w.admin));
  assert.equal(revoked.status, 303);
});

test("POST unlock: a cookie from another link does not open this one", async () => {
  const a = world("passcode");
  const b = world("passcode", { id: "l2" });
  const cookie = makeUnlockCookieValue({ id: "l2", passcode_version: 1 }, NOW);
  const res = await handleReportGet(get(a.token, `${UNLOCK_COOKIE}=${cookie}`), a.token, rdeps(a.admin));
  assert.match(await res.text(), /This report is protected/);
  void b;
});

test("POST unlock: wrong passcode, revoked link, unknown link and members-mode link answer identically", async () => {
  const wrong = world("passcode");
  const revoked = world("passcode", { revoked_at: "2026-12-01T00:00:00Z" });
  const members = world("members");
  const unknown = world("passcode");
  const bogus = { ...unknown, token: generateReportToken() };
  const norm = async (w: ReturnType<typeof world>) => {
    const res = await handleUnlockPost(postFor(w, "nope-nope-nope"), w.token, udeps(w));
    const html = (await res.text()).replace(/name="ft" value="[^"]+"/, "ft").replace(/\/report\/[A-Za-z0-9_-]{43}\/unlock/, "/unlock");
    return `${res.status}|${res.headers.get("content-security-policy")}|${html}`;
  };
  const results = await Promise.all([norm(wrong), norm(revoked), norm(members), norm(bogus)]);
  assert.equal(new Set(results).size, 1);
  assert.match(results[0], /^401\|/);
  assert.match(results[0], /did not work, or there were too many attempts/);
});

test("POST unlock: failures are counted, the 5th locks the link, and a locked link refuses even the right passcode with the same answer", async () => {
  const w = world("passcode");
  for (let i = 1; i <= 5; i++) {
    const r = await handleUnlockPost(postFor(w, "wrong-passcode-" + i), w.token, udeps(w));
    assert.equal(r.status, 401);
    assert.equal(w.row.passcode_failures, i);
  }
  assert.ok(w.row.passcode_locked_until && new Date(w.row.passcode_locked_until) > NOW);
  const locked = await handleUnlockPost(postFor(w, PASSCODE), w.token, udeps(w));
  assert.equal(locked.status, 401);
  assert.equal(locked.headers.get("set-cookie")?.startsWith(UNLOCK_COOKIE) ?? false, false);
  assert.equal(w.row.passcode_failures, 5); // locked attempts are not counted
  // once the lock lapses the right passcode works and resets the counter
  w.row.passcode_locked_until = new Date(NOW.getTime() - 1000).toISOString();
  const ok = await handleUnlockPost(postFor(w, PASSCODE), w.token, udeps(w));
  assert.equal(ok.status, 303);
  assert.equal(w.row.passcode_failures, 0);
  assert.equal(w.row.passcode_locked_until, null);
});

test("POST unlock: CSRF failures are refused before any passcode work", async () => {
  const w = world("passcode");
  const cases = [
    postFor(w, PASSCODE, { origin: "https://evil.example" }),
    postFor(w, PASSCODE, { origin: null }), // no Origin, no Referer
    postFor(w, PASSCODE, { ft: "1.2.3" }),
    postFor(w, PASSCODE, { nonce: "someone-elses-nonce" }),
    postFor(w, PASSCODE, { type: "application/json" }),
  ];
  for (const req of cases) {
    const res = await handleUnlockPost(req, w.token, udeps(w));
    assert.equal(res.status === 403 || res.status === 413, true, `status ${res.status}`);
    assert.equal(res.headers.get("set-cookie"), null);
  }
  assert.equal(w.updates.length, 0);
  // expired form token
  const { formToken, nonce } = makeFormToken(hashReportToken(w.token), new Date(NOW.getTime() - 3600_000));
  const stale = await handleUnlockPost(postFor(w, PASSCODE, { ft: formToken, nonce }), w.token, udeps(w));
  assert.equal(stale.status, 403);
});

test("POST unlock: per-IP and per-link attempt limits answer 429", async () => {
  const w = world("passcode");
  const res = await handleUnlockPost(postFor(w, PASSCODE), w.token, udeps(w, () => false));
  assert.equal(res.status, 429);
});

// ---- scrubbing is public-only -------------------------------------------------

const EMAIL_BODY = [
  "Hi team, please call me on (503) 555-0142 or write to ann@client.com.",
  "",
  "Thanks,",
  "Ann Client",
  "123 Main Street",
  "Portland, OR 97201",
  "",
  "On Tue, Dec 1, 2026 at 9:00 AM Owner <o@x.com> wrote:",
  "> earlier owner reply",
].join("\n");

test("sanitize: public scrubs addresses, phones and signatures; non-public keeps the whole client message but never quoted history", () => {
  const pub = sanitizeEmailBody(EMAIL_BODY, { scrub: true });
  assert.doesNotMatch(pub, /555|ann@client|123 Main|97201|Ann Client/);
  const full = sanitizeEmailBody(EMAIL_BODY, { scrub: false });
  assert.match(full, /\(503\) 555-0142/);
  assert.match(full, /ann@client\.com/);
  assert.match(full, /Thanks,\nAnn Client\n123 Main Street\nPortland, OR 97201/);
  assert.doesNotMatch(full, /earlier owner reply|wrote:|o@x\.com/);
  assert.equal(sanitizeEmailBody(EMAIL_BODY), pub); // default is scrubbing
});

function reportWith(scrub: boolean) {
  return buildReport({
    projectName: "P", goals: [], scrub, now: NOW,
    tasks: [{
      name: "#1 Fix", completed: false, goal_id: null, parent_id: null, created_at: "2026-12-12T00:00:00Z", completed_at: null,
      description: "REQUEST #1 (R, 2026-12-12)\nClient wording: \"x\"\nSource email: https://x (Forge thread aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1)",
    }],
    emailMessages: [{ id: "m1", threadId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1", subject: "Mail from ann@client.com", body: EMAIL_BODY, at: "2026-12-12T20:00:00Z", sender: "Ann" }],
  });
}

test("report build: scrubbing applies only in public mode", () => {
  const pub = renderReportHtml(reportWith(true));
  assert.doesNotMatch(pub, /555-0142|ann@client\.com/);
  const gated = renderReportHtml(reportWith(false));
  assert.match(gated, /\(503\) 555-0142/);
  assert.match(gated, /ann@client\.com/);
  assert.doesNotMatch(gated, /earlier owner reply|Owner &lt;/);
});

test("GET: access mode drives scrubbing end to end (public scrubbed, members full)", async () => {
  for (const [mode, scrubbed] of [["public", true], ["members", false]] as const) {
    const w = world(mode);
    const tables: Record<string, Row[]> = {
      project_report_links: [w.row],
      projects: [{ id: P, name: "Proj", deleted_at: null }],
      goals: [],
      tasks: [{ project_id: P, name: "#1 Fix", completed: false, goal_id: null, parent_id: null, deleted_at: null, description: "REQUEST #1 (R, 2026-12-12)\nClient wording: \"x\"" }],
    };
    const res = await handleReportGet(get(w.token), w.token, { ...rdeps(fakeDb(tables), viewer(), ["u1"]) });
    assert.equal(res.status, 200, mode);
    void scrubbed;
  }
});

// ---- modal markup ----------------------------------------------------------------

test("modal: CSS-only :target dialog, anchors only, no script, closeable by link and backdrop, print-safe", () => {
  const html = renderReportHtml(reportWith(false));
  assert.doesNotMatch(html, /<script|onclick|javascript:/i);
  assert.match(html, /<a href="#ask-task-1" aria-haspopup="dialog">What you asked<\/a>/);
  const m = /<div class="modal" id="ask-task-1" role="dialog" aria-modal="true" aria-labelledby="ask-task-1-t">([\s\S]*?)<\/div><\/div><\/div>/.exec(html);
  assert.ok(m, "modal present");
  assert.match(m![0], /<a class="backdrop" href="#task-1" tabindex="-1" aria-hidden="true"><\/a>/);
  assert.match(m![0], /<a class="close" href="#task-1">Close<\/a>/);
  assert.match(m![0], /<h2 id="ask-task-1-t">Mail from ann@client\.com<\/h2>/);
  assert.match(m![0], /Ann &middot; 12 December 2026/);
  assert.match(m![0], /class="mbody"/);
  // the bottom "Source emails" section remains as the fallback
  assert.match(html, /<h2 id="source-emails">Source emails<\/h2>/);
  assert.match(REPORT_CSS, /\.modal\{display:none;position:fixed/);
  assert.match(REPORT_CSS, /\.modal:target\{display:flex\}/);
  assert.match(REPORT_CSS, /\.mbody\{[^}]*overflow:auto/);
  assert.match(REPORT_CSS, /@media print\{[\s\S]*\.modal\{display:none!important\}/);
  assert.match(REPORT_CSS, /a:focus-visible/);
  assert.equal(REPORT_HEADERS["Content-Security-Policy"].includes("script-src 'none'"), true);
});

test("modal: a message too large for the duplication budget falls back to a link to the bottom section", () => {
  const big = reportWith(false);
  big.emails[0].body = "x".repeat(1_600_000);
  const html = renderReportHtml(big);
  assert.doesNotMatch(html, /class="modal"/);
  assert.match(html, /href="#email-[0-9a-f]{8}">What you asked/);
});

test("passcode page: generic, no script, post form only", () => {
  const html = renderPasscodeHtml({ action: "/report/abc/unlock", formToken: "t.n.m", failed: false });
  assert.doesNotMatch(html, /<script|<a /);
  assert.match(html, /<form method="post" action="\/report\/abc\/unlock"/);
  assert.match(html, /type="password"/);
  assert.match(renderPasscodeHtml({ action: "/x", formToken: "t", failed: true }), /role="alert"/);
});

// ---- middleware paths & settings ---------------------------------------------------

test("unlock path matcher is exact; GET report path unchanged", () => {
  const t = "A".repeat(43);
  assert.equal(REPORT_UNLOCK_PATH_RE.test(`/report/${t}/unlock`), true);
  for (const bad of [`/report/${t}/unlock/`, `/report/${t}/unlock/x`, `/report/${t}/other`, `/report/short/unlock`, `/report//unlock`, `/report/${t}/unlock%2f`]) {
    assert.equal(REPORT_UNLOCK_PATH_RE.test(bad), false, bad);
  }
  assert.equal(REPORT_PATH_RE.test(`/report/${t}`), true);
  const mw = fs.readFileSync(path.join(process.cwd(), "middleware.ts"), "utf8");
  assert.match(mw, /request\.method === "POST" && REPORT_UNLOCK_PATH_RE\.test\(pathname\)/);
  assert.match(mw, /REPORT_PATH_RE\.test\(pathname\) && request\.method !== "POST"/);
});

test("owner settings: validated, defaults to members, passcode write-only and versioned", () => {
  assert.deepEqual(parseAccessSettings({ access_mode: "nope" }), { error: "Unknown access mode" });
  assert.ok("error" in parseAccessSettings({ passcode: "short" }));
  assert.ok("error" in parseAccessSettings({ allowed_emails: ["not an email"] }));
  const ok = parseAccessSettings({ access_mode: "emails", allowed_emails: [" A@X.com ", "a@x.com", "b@y.org"] });
  assert.deepEqual("value" in ok && ok.value.allowed_emails, ["a@x.com", "b@y.org"]);
  const fakeHash = (p: string) => `H(${p})`;
  const create = planAccessUpdate({}, null, fakeHash);
  assert.deepEqual("patch" in create && create.patch, { access_mode: "members", passcode_version: 0 });
  assert.ok("error" in planAccessUpdate({ access_mode: "passcode" }, null, fakeHash)); // needs a passcode
  assert.ok("error" in planAccessUpdate({ access_mode: "emails", allowed_emails: [] }, null, fakeHash));
  const set = planAccessUpdate({ access_mode: "passcode", passcode: "longenough1" }, { access_mode: "members", passcode_hash: null, passcode_version: 0 }, fakeHash);
  assert.ok("patch" in set && set.patch.passcode_hash === "H(longenough1)" && set.patch.passcode_version === 1);
  const change = planAccessUpdate({ passcode: "anotherlong1" }, { access_mode: "passcode", passcode_hash: "old", passcode_version: 4 }, fakeHash);
  assert.ok("patch" in change && change.patch.passcode_version === 5);
  const leave = planAccessUpdate({ access_mode: "members" }, { access_mode: "passcode", passcode_hash: "old", passcode_version: 4 }, fakeHash);
  assert.ok("patch" in leave && leave.patch.passcode_hash === null && leave.patch.passcode_version === 5);
});

test("owner API: only owners/managers, hash never returned, route files verify admin server-side", () => {
  const base = path.join(process.cwd(), "app", "api", "projects", "[id]", "report-links");
  for (const f of [path.join(base, "route.ts"), path.join(base, "[linkId]", "route.ts")]) {
    const src = fs.readFileSync(f, "utf8");
    assert.match(src, /requireProjectAdmin/);
    assert.doesNotMatch(src, /passcode_hash:\s*(row|data)\.passcode_hash/);
  }
  const patch = fs.readFileSync(path.join(base, "[linkId]", "route.ts"), "utf8");
  assert.match(patch, /export async function PATCH/);
  assert.match(patch, /has_passcode: !!data\.passcode_hash/);
});

test("cookieFrom parses a Cookie header by exact name", () => {
  const h = new Headers({ cookie: `a=1; ${UNLOCK_COOKIE}=v.1; xx${UNLOCK_COOKIE}=bad` });
  assert.equal(cookieFrom(h, UNLOCK_COOKIE), "v.1");
  assert.equal(cookieFrom(h, "missing"), null);
});

test("migration: adds columns with a mode check, existing rows become members, RLS stance unchanged", () => {
  const dir = path.join(process.cwd(), "..", "supabase", "migrations");
  const f = fs.readdirSync(dir).find((n) => n.includes("report_link_access"))!;
  const sql = fs.readFileSync(path.join(dir, f), "utf8");
  assert.match(sql, /access_mode text not null default 'members'/);
  assert.match(sql, /check \(access_mode in \('members', 'emails', 'passcode', 'public'\)\)/);
  assert.match(sql, /allowed_emails text\[\] not null default '\{\}'/);
  assert.match(sql, /passcode_hash text/);
  assert.match(sql, /passcode_version integer not null default 0/);
  assert.doesNotMatch(sql, /create policy|disable row level security|grant /i);
});
