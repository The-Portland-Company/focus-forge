/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decideAccess, emailAllowed, type ReportViewer } from "../client-report/access";
import { handleReportGet, type ReportDeps } from "../client-report/handlers";
import { generateReportToken, hashReportToken, ACCESS_MODES, normalizeAccessMode, type ReportLinkRow } from "../client-report/token";
import { buildReport, sanitizeEmailBody } from "../client-report/build";
import { renderReportHtml, REPORT_CSS } from "../client-report/render";
import { REPORT_HEADERS } from "../client-report/headers";
import { REPORT_PATH_RE } from "../client-report/not-found";
import { parseAccessSettings, planAccessUpdate } from "../client-report/settings";

const NOW = new Date("2026-12-16T12:00:00Z");
const P = "p1";

function link(over: Partial<ReportLinkRow> = {}): ReportLinkRow {
  return {
    id: "l1", project_id: P, expires_at: null, revoked_at: null, created_by: null,
    access_mode: "members", allowed_emails: [], ...over,
  };
}
const viewer = (over: Partial<ReportViewer> = {}): ReportViewer => ({ userId: "u1", verifiedEmail: "a@x.com", ...over });
function deps(v: ReportViewer | null, members: string[] = []) {
  return {
    viewer: async () => v,
    isMember: async (u: string, p: string) => p === P && members.includes(u),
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

test("unknown/revoked/expired token behaves like members: login when signed out, 404 only after sign-in", async () => {
  assert.equal(await decideAccess(null, deps(null)), "login");
  assert.equal(await decideAccess(null, deps(viewer(), ["u1"])), "notfound");
});

// ---- handlers (fake database) ----------------------------------------------

type Row = Record<string, any>;
function fakeDb(tables: Record<string, Row[]>, updates: any[] = [], now: () => Date = () => NOW) {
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

function world(mode: ReportLinkRow["access_mode"], extra: Row = {}) {
  const token = generateReportToken();
  const row: Row = {
    id: "l1", project_id: P, token_hash: hashReportToken(token), expires_at: null, revoked_at: null, created_by: null,
    access_mode: mode, allowed_emails: [], ...extra,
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
const get = (token: string) => new Request(`https://forge.example.com/report/${token}`);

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

test("GET handler: scrubbing applies only to public links (public scrubbed; members, emails full)", async () => {
  const T1 = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1";
  for (const mode of ["public", "members", "emails"] as const) {
    const w = world(mode, { created_by: "creator", allowed_emails: ["a@x.com"] });
    const tables: Record<string, Row[]> = {
      project_report_links: [w.row],
      projects: [{ id: P, name: "Proj", deleted_at: null, organization_id: "O1", project_organizations: [] }],
      goals: [],
      tasks: [{ project_id: P, name: "#1 Fix", completed: false, goal_id: null, parent_id: null, deleted_at: null, created_at: "2026-12-12T00:00:00Z",
        description: `REQUEST #1 (R, 2026-12-12)\nClient wording: "x"\nSource email: https://x (Forge thread ${T1})` }],
      email_threads: [{ id: T1, project_id: P, mailbox_id: "mb", created_at: "2026-12-01" }],
      email_messages: [{ id: "m1", thread_id: T1, direction: "inbound", subject: "S", body_text: EMAIL_BODY, body_html: null, sent_at: "2026-12-12T20:00:00Z", received_at: null, created_at: "2026-12-12T20:00:00Z" }],
      email_participants: [{ message_id: "m1", display_name: "Ann", participant_role: "from" }],
    };
    const d = { ...rdeps(fakeDb(tables), viewer(), ["u1"]), canReadThread: async () => true };
    const res = await handleReportGet(get(w.token), w.token, d);
    assert.equal(res.status, 200, mode);
    const html = await res.text();
    assert.match(html, /<h2 id="source-emails">/, mode);
    if (mode === "public") assert.doesNotMatch(html, /555-0142|ann@client\.com|123 Main/, mode);
    else assert.match(html, /555-0142[\s\S]*ann@client\.com[\s\S]*123 Main Street/, mode);
    assert.doesNotMatch(html, /earlier owner reply/, mode);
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
  assert.match(REPORT_CSS, /\.modal:target,\.modal\.is-open\{display:flex\}/);
  assert.match(REPORT_CSS, /\.mbody\{[^}]*overflow:auto/);
  assert.match(REPORT_CSS, /@media print\{[\s\S]*\.modal\{display:none!important\}/);
  assert.match(REPORT_CSS, /a:focus-visible/);
  assert.equal(REPORT_HEADERS["Content-Security-Policy"].includes("script-src 'none'"), true);
});

test("modal: a message too large for the duplication budget falls back to a link to the bottom section", () => {
  const big = reportWith(false);
  big.emails[0].sections[0].text = "x".repeat(1_600_000);
  const html = renderReportHtml(big);
  assert.doesNotMatch(html, /class="modal"/);
  assert.match(html, /href="#email-[0-9a-f]{8}">What you asked/);
});

// ---- middleware paths & settings ---------------------------------------------------

test("owner settings: validated, defaults to members, passcode is not a mode or an input", () => {
  assert.deepEqual(parseAccessSettings({ access_mode: "nope" }), { error: "Unknown access mode" });
  assert.deepEqual(parseAccessSettings({ access_mode: "passcode" }), { error: "Unknown access mode" });
  assert.deepEqual([...ACCESS_MODES], ["members", "emails", "public"]);
  assert.equal(normalizeAccessMode("passcode"), "members"); // fails closed
  assert.deepEqual(parseAccessSettings({ passcode: "longenough1" }), { value: {} }); // ignored, never stored
  assert.ok("error" in parseAccessSettings({ allowed_emails: ["not an email"] }));
  const ok = parseAccessSettings({ access_mode: "emails", allowed_emails: [" A@X.com ", "a@x.com", "b@y.org"] });
  assert.deepEqual("value" in ok && ok.value.allowed_emails, ["a@x.com", "b@y.org"]);
  const create = planAccessUpdate({}, null);
  assert.deepEqual("patch" in create && create.patch, { access_mode: "members", allowed_emails: [] });
  assert.ok("error" in planAccessUpdate({ access_mode: "emails", allowed_emails: [] }, null));
  // allow-list is cleared in members/public mode, kept for emails
  const m1 = planAccessUpdate({ access_mode: "members", allowed_emails: ["a@x.com"] }, null);
  assert.deepEqual("patch" in m1 && m1.patch.allowed_emails, []);
  const m2 = planAccessUpdate({ access_mode: "public" }, { access_mode: "emails" });
  assert.deepEqual("patch" in m2 && m2.patch.allowed_emails, []);
  const m3 = planAccessUpdate({ access_mode: "emails", allowed_emails: ["a@x.com"] }, null);
  assert.deepEqual("patch" in m3 && m3.patch.allowed_emails, ["a@x.com"]);
  for (const x of [create, m1, m2, m3]) assert.doesNotMatch(JSON.stringify(x), /passcode/);
});

test("owner API: only owners/managers, no passcode anywhere, route files verify admin server-side", () => {
  const base = path.join(process.cwd(), "app", "api", "projects", "[id]", "report-links");
  for (const f of [path.join(base, "route.ts"), path.join(base, "[linkId]", "route.ts")]) {
    const src = fs.readFileSync(f, "utf8");
    assert.match(src, /requireProjectAdmin/);
    assert.doesNotMatch(src, /passcode/i);
  }
  const patch = fs.readFileSync(path.join(base, "[linkId]", "route.ts"), "utf8");
  assert.match(patch, /export async function PATCH/);
});

test("migrations: the original access migration is unchanged in intent; a new one retires the passcode", () => {
  const dir = path.join(process.cwd(), "..", "supabase", "migrations");
  const orig = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((n) => n.includes("report_link_access"))!), "utf8");
  assert.match(orig, /access_mode text not null default 'members'/); // history is never rewritten
  const sql = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((n) => n.includes("report_link_drop_passcode"))!), "utf8");
  assert.match(sql, /set access_mode = 'emails'[\s\S]*access_mode = 'passcode' and coalesce\(array_length\(allowed_emails, 1\), 0\) > 0/);
  assert.match(sql, /set access_mode = 'members'\s+where access_mode = 'passcode'/);
  for (const fn of ["report_link_begin_attempt", "report_link_register_failure", "report_link_clear_attempts"]) {
    assert.match(sql, new RegExp(`drop function if exists public\\.${fn}\\(uuid\\)`));
  }
  for (const col of ["passcode_hash", "passcode_version", "passcode_failures", "passcode_locked_until", "passcode_window_started", "passcode_window_attempts"]) {
    assert.match(sql, new RegExp(`drop column if exists ${col}\\b`));
  }
  assert.match(sql, /drop constraint if exists project_report_links_access_mode_check/);
  assert.match(sql, /check \(access_mode in \('members', 'emails', 'public'\)\)/);
  assert.match(sql, /revoke all on public\.project_report_links from anon, authenticated, public/);
  assert.doesNotMatch(sql, /create policy|disable row level security/i);
});

test("middleware lets only GET and POST on the exact report path through; no unlock route exists", () => {
  const t = "A".repeat(43);
  assert.equal(REPORT_PATH_RE.test(`/report/${t}`), true);
  assert.equal(REPORT_PATH_RE.test(`/report/${t}/unlock`), false);
  const mw = fs.readFileSync(path.join(process.cwd(), "middleware.ts"), "utf8");
  assert.match(mw, /REPORT_PATH_RE\.test\(pathname\) && \(request\.method === "GET" \|\| request\.method === "POST"\)/);
  assert.doesNotMatch(mw, /UNLOCK|unlock/);
  assert.equal(fs.existsSync(path.join(process.cwd(), "app", "report", "[token]", "unlock")), false);
});

test("GET: signed-out visitor to members and emails links is redirected to TPC login, never shown a form", async () => {
  for (const mode of ["members", "emails"] as const) {
    const w = world(mode, { allowed_emails: ["ricky@x.com"] });
    const res = await handleReportGet(get(w.token), w.token, rdeps(w.admin));
    assert.equal(res.status, 303, mode);
    assert.equal(res.headers.get("location"), `/auth/login?next=${encodeURIComponent(`/report/${w.token}`)}`, mode);
    assert.equal(await res.text(), "", mode);
    assert.equal(res.headers.get("set-cookie"), null, mode);
  }
});

test("GET: emails link opens for a listed signed-in viewer; an unlisted one gets the identical 404 an unknown link gets", async () => {
  const w = world("emails", { allowed_emails: ["ricky@x.com"] });
  const ok = await handleReportGet(get(w.token), w.token, rdeps(w.admin, viewer({ userId: null, verifiedEmail: "Ricky@X.com" })));
  assert.equal(ok.status, 200);
  assert.doesNotMatch(await ok.text(), /passcode/i);
  const no = await handleReportGet(get(w.token), w.token, rdeps(w.admin, viewer({ verifiedEmail: "other@x.com" })));
  const bogus = generateReportToken();
  const unknown = await handleReportGet(get(bogus), bogus, rdeps(w.admin, viewer({ verifiedEmail: "other@x.com" })));
  assert.equal(no.status, 404);
  assert.equal(unknown.status, 404);
  assert.equal(await no.text(), await unknown.text());
});

test("report css and markup carry no passcode gate", () => {
  assert.doesNotMatch(REPORT_CSS, /\.gate\b/);
  assert.doesNotMatch(renderReportHtml(reportWith(false)), /passcode|type="password"|<form/i);
});

test("sign-in redirect round trip keeps the validated modal query and nothing else", async () => {
  const w = world("members");
  const req = (q: string) => new Request(`https://forge.example.com/report/${w.token}${q}`);
  const res = await handleReportGet(req("?done=7&proof=task-7.1&utm=x"), w.token, rdeps(w.admin));
  assert.equal(res.headers.get("location"), `/auth/login?next=${encodeURIComponent(`/report/${w.token}?done=7&proof=task-7.1`)}`);
  const ask = await handleReportGet(req("?ask=3"), w.token, rdeps(w.admin));
  assert.equal(ask.headers.get("location"), `/auth/login?next=${encodeURIComponent(`/report/${w.token}?ask=3`)}`);
  // hostile values never reach the return path, and it is always a same-origin /report/<token> path
  for (const q of ["?done=//evil.example", "?done=%2F%2Fevil.example", "?ask=https://evil.example", "?done=1%0d%0aLocation:x", "?next=//evil.example&done=1x"]) {
    const r = await handleReportGet(req(q), w.token, rdeps(w.admin));
    const next = decodeURIComponent(new URL(r.headers.get("location")!, "https://forge.example.com").searchParams.get("next")!);
    assert.equal(next, `/report/${w.token}`, q);
  }
});

