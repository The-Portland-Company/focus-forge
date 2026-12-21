/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { handleReportApprove, handleReportGet, type ReportDeps } from "../client-report/handlers";
import { generateReportToken, hashReportToken } from "../client-report/token";
import type { ReportViewer } from "../client-report/access";
import { mintApprovalCsrf, sameOrigin } from "../client-report/csrf";
import { buildReport, loadClientReport, type ClientReport } from "../client-report/build";
import { renderReportHtml, REPORT_CSS } from "../client-report/render";
import { REPORT_HEADERS } from "../client-report/headers";
import { formatLaDateTime } from "../client-report/dates";

process.env.AGENT_APPROVAL_SECRET = "test-approval-secret";

const NOW = new Date("2026-12-17T20:42:00Z"); // 12:42 PM PST
const P = "00000000-0000-4000-8000-0000000000a1";
const P2 = "00000000-0000-4000-8000-0000000000a2";
const T1 = "11111111-1111-4111-8111-111111111111";
const T_FOREIGN = "22222222-2222-4222-8222-222222222222";

type Row = Record<string, any>;
function fakeDb(tables: Record<string, Row[]>) {
  const writes: Array<{ table: string; row: Row; opts: any }> = [];
  const db = {
    writes,
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      const q: any = {
        select() { return q; },
        eq(c: string, v: unknown) { filters.push((r) => r[c] === v); return q; },
        is(c: string, v: unknown) { filters.push((r) => (r[c] ?? null) === v); return q; },
        in(c: string, v: unknown[]) { filters.push((r) => v.includes(r[c])); return q; },
        update() { return q; },
        order() { return q; },
        limit() { return q; },
        upsert(row: Row, opts: any) {
          writes.push({ table, row, opts });
          const t = (tables[table] ??= []);
          const i = t.findIndex((r) => r.project_id === row.project_id && r.task_id === row.task_id && r.side === row.side);
          if (i >= 0) t[i] = { ...t[i], ...row }; else t.push({ ...row });
          return Promise.resolve({ error: null });
        },
        maybeSingle: async () => ({ data: (tables[table] ?? []).find((r) => filters.every((f) => f(r))) ?? null, error: null }),
        then(res: any, rej: any) {
          return Promise.resolve({ data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
  return db;
}

function world(mode = "members") {
  const token = generateReportToken();
  const tables: Record<string, Row[]> = {
    project_report_links: [{ id: "l1", project_id: P, token_hash: hashReportToken(token), expires_at: null, revoked_at: null, created_by: null, access_mode: mode, allowed_emails: [] }],
    projects: [{ id: P, name: "VarCentral", deleted_at: null }],
    goals: [{ id: "g1", project_id: P, name: "Goal", description: null, deleted_at: null }],
    tasks: [
      { id: T1, project_id: P, name: "#1 Do it", description: "REQUEST #1 (R, 2026-12-12)", completed: false, goal_id: "g1", parent_id: null, deleted_at: null },
      { id: T_FOREIGN, project_id: P2, name: "#9 Other project", description: null, completed: false, goal_id: null, parent_id: null, deleted_at: null },
    ],
    profiles: [{ id: "u1", email: "ricky@x.com", first_name: "Ricky", last_name: "Klontz", display_name: null }],
    report_task_approvals: [],
  };
  return { token, tables, db: fakeDb(tables) };
}

const viewer: ReportViewer = { userId: "u1", verifiedEmail: "ricky@x.com" };
function rdeps(db: any, v: ReportViewer | null = viewer): ReportDeps {
  return { admin: db, viewer: async () => v, isMember: async (u) => u === "u1", canReadThread: async () => false, allow: () => true, clientIp: "1.2.3.4", now: NOW };
}
function post(token: string, fields: Record<string, string>, headers: Record<string, string> = {}) {
  return new Request(`https://forge.example.com/report/${token}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://forge.example.com", ...headers },
    body: new URLSearchParams(fields).toString(),
  });
}
const good = (over: Record<string, string> = {}, v: ReportViewer | null = viewer) => ({
  op: "approve", task: T1, side: "tpc", value: "1", a: "task-1", csrf: mintApprovalCsrf("l1", v) ?? "", ...over,
});

// ---- handler ---------------------------------------------------------------

test("approve: records who + when, upserts on the PK, and redirects to the task anchor", async () => {
  const w = world();
  const res = await handleReportApprove(post(w.token, good()), w.token, rdeps(w.db));
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), `/report/${w.token}#task-1`);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(w.db.writes.length, 1);
  const { row, opts } = w.db.writes[0];
  assert.deepEqual(opts, { onConflict: "project_id,task_id,side" });
  assert.equal(row.project_id, P);
  assert.equal(row.task_id, T1);
  assert.equal(row.side, "tpc");
  assert.equal(row.approved, true);
  assert.equal(row.approved_by_user, "u1");
  assert.equal(row.approved_by_email, "ricky@x.com");
  assert.equal(row.approved_by_name, "Ricky Klontz");
  assert.equal(row.approved_at, NOW.toISOString());
});

test("approve: toggling off records approved=false for that side only", async () => {
  const w = world();
  await handleReportApprove(post(w.token, good({ side: "client" })), w.token, rdeps(w.db));
  await handleReportApprove(post(w.token, good({ side: "client", value: "0" })), w.token, rdeps(w.db));
  assert.equal(w.db.writes.length, 2);
  assert.equal(w.db.writes[1].row.approved, false);
  assert.equal(w.db.writes[1].row.side, "client");
  assert.equal(w.tables.report_task_approvals.length, 1);
  assert.equal(w.tables.report_task_approvals[0].approved, false);
});

test("approve: an emails-mode viewer with no Forge profile is recorded by verified email", async () => {
  const w = world("emails");
  w.tables.project_report_links[0].allowed_emails = ["client@x.com"];
  const v: ReportViewer = { userId: null, verifiedEmail: "client@x.com" };
  const res = await handleReportApprove(post(w.token, good({}, v)), w.token, rdeps(w.db, v));
  assert.equal(res.status, 303);
  assert.equal(w.db.writes[0].row.approved_by_user, null);
  assert.equal(w.db.writes[0].row.approved_by_email, "client@x.com");
  assert.equal(w.db.writes[0].row.approved_by_name, "client@x.com");
});

test("approve: public link and signed-out visitors never write", async () => {
  const pub = world("public");
  const r1 = await handleReportApprove(post(pub.token, good()), pub.token, rdeps(pub.db));
  assert.equal(r1.status, 303);
  assert.equal(pub.db.writes.length, 0);
  const pub2 = await handleReportApprove(post(pub.token, good({}, null)), pub.token, rdeps(pub.db, null));
  assert.equal(pub2.status, 303);
  assert.equal(pub.db.writes.length, 0);

  const w = world();
  const r2 = await handleReportApprove(post(w.token, good({}, null)), w.token, rdeps(w.db, null));
  assert.equal(r2.status, 303);
  assert.match(r2.headers.get("location")!, /^\/auth\/login/);
  assert.equal(w.db.writes.length, 0);
});

test("approve: a signed-in viewer with no access gets the hardened 404 and no write", async () => {
  const w = world();
  const stranger: ReportViewer = { userId: "u-other", verifiedEmail: "x@y.com" };
  const res = await handleReportApprove(post(w.token, good({}, stranger)), w.token, rdeps(w.db, stranger));
  assert.equal(res.status, 404);
  assert.equal(w.db.writes.length, 0);
});

test("approve: a task from another project is rejected", async () => {
  const w = world();
  const res = await handleReportApprove(post(w.token, good({ task: T_FOREIGN })), w.token, rdeps(w.db));
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), `/report/${w.token}#task-1`);
  assert.equal(w.db.writes.length, 0);
});

test("approve: bad side / value / task / op / content-type are rejected with the hardened 404", async () => {
  const w = world();
  for (const bad of <Array<Record<string, string>>>[{ side: "both" }, { side: "" }, { value: "2" }, { value: "true" }, { task: "not-a-uuid" }, { task: "" }, { op: "delete" }]) {
    const res = await handleReportApprove(post(w.token, good(bad)), w.token, rdeps(w.db));
    assert.equal(res.status, 404, JSON.stringify(bad));
  }
  const json = new Request(`https://forge.example.com/report/${w.token}`, {
    method: "POST", headers: { "content-type": "application/json", origin: "https://forge.example.com" }, body: "{}",
  });
  assert.equal((await handleReportApprove(json, w.token, rdeps(w.db))).status, 404);
  assert.equal((await handleReportApprove(post("short", good()), "short", rdeps(w.db))).status, 404);
  assert.equal(w.db.writes.length, 0);
});

test("approve: missing, wrong, other-link and other-viewer CSRF tokens are rejected", async () => {
  const w = world();
  const other: ReportViewer = { userId: "u2", verifiedEmail: "b@x.com" };
  for (const csrf of ["", "deadbeef", "0".repeat(64), mintApprovalCsrf("l-other", viewer)!, mintApprovalCsrf("l1", other)!]) {
    const res = await handleReportApprove(post(w.token, good({ csrf })), w.token, rdeps(w.db));
    assert.equal(res.status, 303);
  }
  const noField = good();
  delete (noField as any).csrf;
  assert.equal((await handleReportApprove(post(w.token, noField), w.token, rdeps(w.db))).status, 303);
  assert.equal(w.db.writes.length, 0);
});

test("approve: cross-origin, null-origin and header-less requests are rejected before any lookup", async () => {
  const w = world();
  for (const headers of [{ origin: "https://evil.example" }, { origin: "null" }, { origin: "" }, { origin: "https://forge.example.com.evil.io" }]) {
    const res = await handleReportApprove(post(w.token, good(), headers), w.token, rdeps(w.db));
    assert.equal(res.status, 303, JSON.stringify(headers));
  }
  const noOrigin = new Request(`https://forge.example.com/report/${w.token}`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(good()).toString(),
  });
  assert.equal((await handleReportApprove(noOrigin, w.token, rdeps(w.db))).status, 303);
  const crossSite = post(w.token, good(), { "sec-fetch-site": "cross-site" });
  assert.equal((await handleReportApprove(crossSite, w.token, rdeps(w.db))).status, 303);
  assert.equal(w.db.writes.length, 0);
  // Referer is accepted when Origin is absent.
  const ref = new Request(`https://forge.example.com/report/${w.token}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", referer: `https://forge.example.com/report/${w.token}` },
    body: new URLSearchParams(good()).toString(),
  });
  assert.equal(sameOrigin(ref), true);
  assert.equal((await handleReportApprove(ref, w.token, rdeps(w.db))).status, 303);
  assert.equal(w.db.writes.length, 1);
});

test("approve: rate limited, oversize body rejected, a fragment-injecting anchor is dropped", async () => {
  const w = world();
  const limited = { ...rdeps(w.db), allow: () => false };
  assert.equal((await handleReportApprove(post(w.token, good()), w.token, limited)).status, 429);
  const big = await handleReportApprove(post(w.token, good({ a: "x".repeat(5000) })), w.token, rdeps(w.db));
  assert.equal(big.status, 404);
  const res = await handleReportApprove(post(w.token, good({ a: "x\r\nSet-Cookie: a=b" })), w.token, rdeps(w.db));
  assert.equal(res.headers.get("location"), `/report/${w.token}`);
});

test("approve: a database failure is a hardened 503, never detail", async () => {
  const w = world();
  (w.db as any).from = () => { throw new Error("boom secret detail"); };
  const res = await handleReportApprove(post(w.token, good()), w.token, rdeps(w.db));
  assert.equal(res.status, 503);
  assert.doesNotMatch(await res.text(), /boom|secret/);
});

test("csrf token is bound to link and viewer, and absent without a secret or identity", () => {
  const a = mintApprovalCsrf("l1", viewer);
  assert.match(a!, /^[0-9a-f]{64}$/);
  assert.equal(a, mintApprovalCsrf("l1", viewer));
  assert.notEqual(a, mintApprovalCsrf("l2", viewer));
  assert.notEqual(a, mintApprovalCsrf("l1", { userId: "u9", verifiedEmail: null }));
  assert.equal(mintApprovalCsrf("l1", null), null);
  assert.equal(mintApprovalCsrf("l1", { userId: null, verifiedEmail: null }), null);
  const saved = [process.env.AGENT_APPROVAL_SECRET, process.env.SUPABASE_SERVICE_ROLE_KEY];
  delete process.env.AGENT_APPROVAL_SECRET;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert.equal(mintApprovalCsrf("l1", viewer), null);
  process.env.AGENT_APPROVAL_SECRET = saved[0];
  if (saved[1]) process.env.SUPABASE_SERVICE_ROLE_KEY = saved[1];
});

// ---- GET wiring ------------------------------------------------------------

test("GET: a member gets working forms; a public link gets none", async () => {
  const w = world();
  const res = await handleReportGet(new Request(`https://forge.example.com/report/${w.token}`), w.token, rdeps(w.db));
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, new RegExp(`<form method="post" action="/report/${w.token}">`));
  assert.match(html, new RegExp(`name="csrf" value="${mintApprovalCsrf("l1", viewer)}"`));
  assert.match(html, /Approve \(VarCentral\)/);

  const pub = world("public");
  const html2 = await (await handleReportGet(new Request(`https://forge.example.com/report/${pub.token}`), pub.token, rdeps(pub.db, null))).text();
  assert.doesNotMatch(html2, /<form|<button/);
  assert.match(html2, /Not approved by TPC/);
});

// ---- render ----------------------------------------------------------------

function report(over: Partial<ClientReport> = {}): ClientReport {
  return {
    projectName: "VarCentral", generatedOn: "2026-12-17", total: 1, done: 0, needsAnswer: [], emails: [],
    groups: [{
      goalName: "G",
      tasks: [{
        id: T1, anchor: "task-1", title: "#1 Do it", status: "todo", percent: null, requestedOn: null, createdOn: null, completedOn: null,
        clientWording: null, proof: null, blocker: null, emailAnchor: null, videos: [], extras: [],
      }],
    }],
    ...over,
  };
}
const OPEN = { token: "A".repeat(43), csrf: "c".repeat(64) };

test("render: two controls per row, unapproved shows Approve buttons, no script", () => {
  const html = renderReportHtml(report(), { approve: OPEN });
  assert.equal((html.match(/<form method="post"/g) ?? []).length, 2);
  assert.match(html, /Approve \(TPC\)/);
  assert.match(html, /Approve \(VarCentral\)/);
  assert.match(html, /name="side" value="tpc"/);
  assert.match(html, /name="side" value="client"/);
  assert.match(html, /name="value" value="1"/);
  assert.match(html, new RegExp(`name="task" value="${T1}"`));
  assert.doesNotMatch(html, /<script|\sstyle="|\son[a-z]+=/i);
  assert.doesNotMatch(html, /class="tip"/);
});

test("render: an approved side shows a pressed button, a toggle-off value and a tooltip with name and LA time", () => {
  const html = renderReportHtml(
    report({ approvals: { [T1]: { tpc: { by: 'Ricky <b>"K"</b>', at: "2026-12-17T20:42:00Z" } } } }),
    { approve: OPEN },
  );
  assert.match(html, /aria-pressed="true"[^>]*><span class="spin" aria-hidden="true"><\/span>&#10003; Approved by TPC/);
  assert.match(html, /<span class="tip" role="tooltip" id="tip-task-1-tpc">Approved by Ricky &lt;b&gt;&quot;K&quot;&lt;\/b&gt; &middot; 17 Dec 2026, 12:42 PM PST<\/span>/);
  assert.doesNotMatch(html, /<b>/);
  assert.match(html, /name="value" value="0"/);
  assert.match(html, /Approve \(VarCentral\)/); // other side untouched
});

test("render: the client label comes from the project name and is escaped", () => {
  const html = renderReportHtml(report({ projectName: 'Acme <i>&"' }), { approve: OPEN });
  assert.match(html, /Approve \(Acme &lt;i&gt;&amp;&quot;\)/);
  assert.doesNotMatch(html, /<i>/);
});

test("render: without approve options (public / signed-out) there are no forms or buttons, only status", () => {
  const html = renderReportHtml(report({ approvals: { [T1]: { client: { by: "", at: "2026-12-17T20:42:00Z" } } } }));
  assert.doesNotMatch(html, /<form|<button|<input/);
  assert.match(html, /Not approved by TPC/);
  assert.match(html, /&#10003; Approved by VarCentral/);
  assert.match(html, /role="tooltip"[^>]*>Approved &middot; 17 Dec 2026, 12:42 PM PST</);
});

test("render: tasks without an id never get a form", () => {
  const r = report();
  r.groups[0].tasks[0].id = "";
  assert.doesNotMatch(renderReportHtml(r, { approve: OPEN }), /<form/);
});

test("CSP: form-action is 'self', script-src stays 'none', nothing else loosened", () => {
  const csp = REPORT_HEADERS["Content-Security-Policy"];
  assert.match(csp, /form-action 'self'/);
  assert.doesNotMatch(csp, /form-action 'none'/);
  assert.match(csp, /script-src 'none'/);
  assert.match(csp, /default-src 'none'/);
  assert.doesNotMatch(csp, /unsafe|\*/);
});

test("formatLaDateTime: America/Los_Angeles, DST aware, junk -> empty", () => {
  assert.equal(formatLaDateTime("2026-12-17T20:42:00Z"), "17 Dec 2026, 12:42 PM PST");
  assert.equal(formatLaDateTime("2026-07-04T20:05:00Z"), "4 Jul 2026, 1:05 PM PDT");
  assert.equal(formatLaDateTime("nope"), "");
  assert.equal(formatLaDateTime(null), "");
});

// ---- build -----------------------------------------------------------------

test("build: ReportTask carries the database task id", () => {
  const r = buildReport({
    projectName: "P", scrub: false, now: NOW, emailMessages: [],
    goals: [{ id: "g1", name: "G" }],
    tasks: [{ id: T1, name: "#1 Do it", description: "REQUEST #1 (R, 2026-12-12)", completed: false, goal_id: "g1", parent_id: null }],
  });
  assert.equal(r.groups[0].tasks[0].id, T1);
});

test("load: granted approvals are applied by task id; revoked ones are not; public scrubs identities", async () => {
  const w = world();
  w.tables.report_task_approvals.push(
    { project_id: P, task_id: T1, side: "tpc", approved: true, approved_by_name: "Ricky Klontz", approved_by_email: "ricky@x.com", approved_at: "2026-12-17T20:42:00Z" },
    { project_id: P, task_id: T1, side: "client", approved: false, approved_by_name: "Ricky", approved_by_email: null, approved_at: "2026-12-17T20:43:00Z" },
    { project_id: P2, task_id: T_FOREIGN, side: "tpc", approved: true, approved_by_name: "Other", approved_by_email: null, approved_at: "2026-12-17T20:44:00Z" },
  );
  const opts = { createdBy: null, canReadThread: async () => false, now: NOW };
  const r = await loadClientReport(w.db, P, { ...opts, scrub: false });
  assert.deepEqual(r!.approvals, { [T1]: { tpc: { by: "Ricky Klontz", at: "2026-12-17T20:42:00Z" } } });
  assert.equal(r!.groups[0].tasks[0].id, T1);
  const pub = await loadClientReport(w.db, P, { ...opts, scrub: true });
  assert.equal(pub!.approvals![T1].tpc!.by, "");
});

test("load: an approvals failure degrades to no approvals, not a failed report", async () => {
  const w = world();
  const orig = w.db.from.bind(w.db);
  (w.db as any).from = (t: string) => {
    if (t === "report_task_approvals") throw new Error("relation does not exist");
    return orig(t);
  };
  const r = await loadClientReport(w.db, P, { createdBy: null, canReadThread: async () => false, now: NOW });
  assert.deepEqual(r!.approvals, {});
  assert.equal(r!.groups[0].tasks.length, 1);
});

// ---- "What was done" modal toggles ------------------------------------------

function proofReport(over: Partial<ClientReport> = {}): ClientReport {
  const r = report(over);
  r.groups[0].tasks[0].videos = [{
    key: "u/abc/abcd1234.mp4", embedUrl: "https://snap.example/embed/abcd1234", watchUrl: "https://snap.example/w/abcd1234",
    caption: "Cancel flow", source: null, steps: [],
  }];
  return r;
}
function doneModal(html: string): string {
  const m = /<div class="modal[^"]*" id="done-task-1"[\s\S]*?<div class="panes">/.exec(html);
  assert.ok(m, "done modal present");
  return m![0];
}

test("modal: two icon-only toggles sit in the header immediately before the X, same form + CSRF, return to the modal", () => {
  const html = renderReportHtml(proofReport(), { approve: OPEN });
  const head = doneModal(html);
  const grp = /<div class="mappr">([\s\S]*?)<\/div><a class="close x"/.exec(head);
  assert.ok(grp, "toggle group directly precedes the close link");
  assert.equal((grp![1].match(/<form method="post" action="\/report\/A{43}">/g) ?? []).length, 2);
  assert.match(grp![1], /name="op" value="approve"/);
  assert.match(grp![1], /name="side" value="tpc"/);
  assert.match(grp![1], /name="side" value="client"/);
  assert.match(grp![1], new RegExp(`name="task" value="${T1}"`));
  assert.match(grp![1], /name="a" value="done-task-1"/);
  assert.match(grp![1], new RegExp(`name="csrf" value="${"c".repeat(64)}"`));
  assert.match(grp![1], /aria-pressed="false" aria-label="Approve \(TPC\)"/);
  assert.match(grp![1], /<span class="tip" role="tooltip" id="mtip-task-1-tpc">Approve \(TPC\)<\/span>/);
  // icon only: no visible label text outside the tooltip
  assert.doesNotMatch(grp![1].replace(/<span class="tip"[\s\S]*?<\/span>/g, ""), />[A-Za-z]/);
  assert.doesNotMatch(html, /<script|\sstyle="|\son[a-z]+=/i);
  // the in-row control still exists in addition
  assert.match(html, /<div class="cell appr">/);
});

test("modal: approved state is pressed, toggles off, and the tooltip carries who/when (escaped)", () => {
  const html = renderReportHtml(
    proofReport({ approvals: { [T1]: { client: { by: "R <b>", at: "2026-12-17T20:42:00Z" } } } }),
    { approve: OPEN },
  );
  const head = doneModal(html);
  assert.match(head, /name="side" value="client"><input type="hidden" name="value" value="0"/);
  assert.match(head, /aria-pressed="true" aria-label="Approved by VarCentral"/);
  assert.match(head, /id="mtip-task-1-client">Approved by VarCentral &middot; R &lt;b&gt; &middot; 17 Dec 2026, 12:42 PM PST</);
  assert.doesNotMatch(head, /<b>/);
});

test("modal: read-only viewers get status icons with tooltips, never forms", () => {
  const head = doneModal(renderReportHtml(proofReport()));
  assert.doesNotMatch(head, /<form|<button|<input/);
  assert.match(head, /class="st"[^>]*aria-label="Not approved by TPC"/);
});

test("scroll jump: the page no longer smooth-scrolls (a fragment redirect would animate down from the top)", () => {
  assert.doesNotMatch(REPORT_CSS, /scroll-behavior\s*:\s*smooth/);
});

test("approve from the modal: redirect returns to the modal fragment, an in-row approve returns to the task", async () => {
  const w = world();
  const r = await handleReportApprove(post(w.token, good({ a: "done-task-1" })), w.token, rdeps(w.db));
  assert.equal(r.headers.get("location"), `/report/${w.token}#done-task-1`);
});
