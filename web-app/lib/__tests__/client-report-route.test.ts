/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { renderReportHtml, anchorId, linkify, isHiddenHost, REPORT_CSS_HASH, REPORT_CSS } from "../client-report/render";
import { REPORT_HEADERS } from "../client-report/headers";
import type { ClientReport } from "../client-report/build";
import * as reportRoute from "../../app/report/[token]/route";

const ALLOWED_EXPORTS = new Set(["GET", "POST", "dynamic"]);

test("the report route exports no mutating handlers", () => {
  const names = Object.keys(reportRoute);
  for (const n of names) assert.ok(ALLOWED_EXPORTS.has(n), `unexpected export ${n}`);
  for (const m of ["PUT", "PATCH", "DELETE"]) {
    assert.equal((reportRoute as Record<string, unknown>)[m], undefined, m);
  }
  assert.equal(typeof reportRoute.GET, "function");
  assert.equal(typeof reportRoute.POST, "function");
});

test("only route.ts exists under app/report and it has no write verbs in source", () => {
  const dir = path.join(process.cwd(), "app", "report");
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else files.push(f);
    }
  };
  walk(dir);
  assert.deepEqual(files.map((f) => path.relative(dir, f)).sort(), [path.join("[token]", "route.ts")]);
  // Only GET and the approval POST: no PUT/PATCH/DELETE.
  const get = fs.readFileSync(path.join(dir, "[token]", "route.ts"), "utf8");
  assert.doesNotMatch(get, /export\s+(async\s+)?(function|const)\s+(PUT|PATCH|DELETE)\b/);
  assert.match(get, /export\s+async\s+function\s+GET\b/);
  assert.match(get, /export\s+async\s+function\s+POST\b/);
  assert.doesNotMatch(get, /dangerouslySetInnerHTML|"use client"/);
});

test("render source never uses dangerouslySetInnerHTML", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "lib", "client-report", "render.ts"), "utf8");
  assert.doesNotMatch(src, /dangerouslySetInnerHTML/);
});

test("required response headers", () => {
  assert.equal(REPORT_HEADERS["X-Robots-Tag"], "noindex, nofollow");
  assert.equal(REPORT_HEADERS["Cache-Control"], "private, no-store");
  // Must be "same-origin", not "no-referrer": "no-referrer" sends Origin: null on
  // the approval form's same-origin POST, which sameOrigin() rejects (the toggle
  // then silently fails). The token still never leaves the origin.
  assert.equal(REPORT_HEADERS["Referrer-Policy"], "same-origin");
  const csp = REPORT_HEADERS["Content-Security-Policy"];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /script-src 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
});

const REPORT: ClientReport = {
  projectName: "<script>alert(1)</script>Proj",
  generatedOn: "2026-12-15",
  total: 2,
  done: 1,
  needsAnswer: [],
  emails: [
    {
      anchor: "email-abcd1234",
      subject: "Re: <b>Notes</b>",
      date: "2026-12-12",
      sender: "Ricky <script>x</script>",
      body: "Hi <img src=x onerror=alert(1)> & \"quotes\"\nsecond line",
      sections: [{ kind: "body", heading: null, text: "Hi <img src=x onerror=alert(1)> & \"quotes\"\nsecond line" }],
      listedAttachments: [], gmail: false,
      tasks: [{ anchor: "task-1", title: "<img src=x onerror=alert(1)>" }],
    },
  ],
  groups: [
    {
      goalName: "Goal <b>x</b>",
      tasks: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          anchor: "task-1",
          emailAnchor: "email-abcd1234",
          title: "<img src=x onerror=alert(1)>",
          status: "done",
          percent: null,
          requestedOn: "2026-12-12", createdOn: "2026-12-13", completedOn: "2026-12-14",
          clientWording: '"quoted" & <i>wording</i>',
          proof: "See https://example.com/a?b=1&c=2 and http://insecure.test/x and javascript:alert(1) and https://mail.google.com/mail/#all/1",
          blocker: null,
          videos: [], extras: [],
        },
        {
          id: "22222222-2222-4222-8222-222222222222",
          anchor: "task-2",
          emailAnchor: null,
          title: "Blocked",
          status: "waiting",
          percent: 50,
          requestedOn: null, createdOn: null, completedOn: null,
          clientWording: null,
          proof: null,
          blocker: "Need number",
          videos: [], extras: [],
        },
      ],
    },
  ],
};
REPORT.needsAnswer = [REPORT.groups[0].tasks[1]];

test("document referrer meta is same-origin (matches the header; not no-referrer)", () => {
  // The <meta name="referrer"> governs the document, so if it were "no-referrer"
  // it would override the same-origin header and send Origin: null on the approval
  // POST, breaking the toggle. It must stay in step with REPORT_HEADERS.
  const html = renderReportHtml(REPORT);
  assert.match(html, /<meta name="referrer" content="same-origin">/);
  assert.doesNotMatch(html, /<meta name="referrer" content="no-referrer">/);
  assert.equal(REPORT_HEADERS["Referrer-Policy"], "same-origin");
});

test("all task text is escaped and only https links are rendered, with safe rel", () => {
  const html = renderReportHtml(REPORT);
  assert.ok(html.startsWith("<!DOCTYPE html>"));
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<img(?! class="ic tpcl" src="data:image\/png;base64,)/i); // only the inline TPC logo may be an <img>
  assert.doesNotMatch(html, /<b>x/);
  assert.match(html, /&lt;script&gt;/);
  const web = (html.match(/<a [^>]*>/g) ?? []).filter((a) => /href="https?:/.test(a));
  // the same link may appear in the row and in the "What was done" modal header; no other web link may exist
  assert.ok(web.length >= 1);
  for (const w of web) {
    assert.match(w, /href="https:\/\/example\.com\/a\?b=1&amp;c=2"/);
    assert.match(w, /rel="noopener noreferrer nofollow"/);
  }
  assert.doesNotMatch(html, /href="http:/);
  assert.doesNotMatch(html, /href="javascript:/);
  assert.doesNotMatch(html, /mail\.google\.com/);
  assert.match(html, /1 of 2 complete/);
  assert.match(html, /Needs your answer/);
  assert.match(html, /Waiting on you/);
  assert.match(html, /The Portland Company/);
  assert.doesNotMatch(html, /<script|<link|<iframe|<form/i);
  assert.doesNotMatch(html, /<b>Notes|<img(?! class="ic tpcl" src="data:image\/png;base64,)/i);
  assert.doesNotMatch(html, /\sstyle="/i); // CSP forbids inline style attributes
});

test("email body is escaped plain text and wrapped in email_off; anchors link both ways", () => {
  const html = renderReportHtml(REPORT);
  assert.match(html, /<!--email_off-->[\s\S]*<!--\/email_off-->/);
  assert.match(html, /Hi &lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;quotes&quot;/);
  assert.match(html, /id="email-abcd1234"/);
  assert.match(html, /href="#ask-task-\d+"[^>]*>What you asked/); // task -> modal
  assert.match(html, /<div class="modal" id="ask-task-\d+" role="dialog" aria-modal="true" aria-labelledby="ask-task-\d+-t">/);
  assert.match(html, /id="task-1"/);
  assert.match(html, /href="#task-1"/); // title, what was done, email back-link
  assert.doesNotMatch(html, /href="https?:\/\/mail\.google/);
  assert.doesNotMatch(html, /\[email protected\]/);
});

test("inline stylesheet is unmodified by escaping so the CSP hash matches", async () => {
  const { createHash } = await import("node:crypto");
  const html = renderReportHtml(REPORT);
  const m = /<style>([\s\S]*?)<\/style>/.exec(html);
  assert.ok(m);
  assert.equal(m![1], REPORT_CSS);
  assert.equal(`sha256-${createHash("sha256").update(m![1]).digest("base64")}`, REPORT_CSS_HASH);
});

test("linkify drops the owner's mailbox and non-https urls", () => {
  const parts = linkify("a https://mail.google.com/x b http://x.test c https://ok.test/p.");
  const links = parts.filter((p) => typeof p !== "string");
  assert.deepEqual(links, [{ href: "https://ok.test/p", label: "https://ok.test/p" }]);
});

test("mailbox hosts are hidden after normalization and suffix matching", () => {
  for (const h of [
    "mail.google.com", "MAIL.GOOGLE.COM", "mail.google.com.", "mail.google.com..",
    "gmail.com", "www.gmail.com", "googlemail.com", "googlemail.com.", "x.googlemail.com",
  ]) {
    assert.equal(isHiddenHost(h), true, h);
  }
  for (const h of ["example.com", "notgmail.com", "gmail.com.evil.test", "mail.google.com.evil.test", "google.com"]) {
    assert.equal(isHiddenHost(h), false, h);
  }
  const text = "https://mail.google.com./mail/x https://googlemail.com/a https://GMAIL.com./b https://ok.test/";
  const links = linkify(text).filter((p) => typeof p !== "string");
  assert.deepEqual(links, [{ href: "https://ok.test/", label: "https://ok.test/" }]);
  const html = renderReportHtml({
    ...REPORT,
    groups: [{ goalName: "g", tasks: [{ ...REPORT.groups[0].tasks[0], proof: text }] }],
  });
  assert.doesNotMatch(html, /mail\.google|googlemail|gmail/i);
});

test("revoke route keeps its project_id scoping (cannot revoke another project's link)", () => {
  const src = fs.readFileSync(
    path.join(process.cwd(), "app", "api", "projects", "[id]", "report-links", "[linkId]", "route.ts"),
    "utf8",
  );
  assert.match(src, /\.eq\("id", linkId\)/);
  assert.match(src, /\.eq\("project_id", projectId\)/);
  assert.match(src, /requireProjectAdmin\(/);
});

test("every 404 shares one body and header set", async () => {
  const { notFoundResponse, NOT_FOUND_HEADERS } = await import("../client-report/not-found");
  const a = notFoundResponse();
  assert.equal(a.status, 404);
  for (const [k, v] of Object.entries(NOT_FOUND_HEADERS)) assert.equal(a.headers.get(k), v);
  assert.match(a.headers.get("content-security-policy")!, /frame-ancestors 'none'/);
});

test("blocked-host urls are dropped from visible text, including with userinfo", () => {
  for (const u of [
    "https://x@mail.google.com/",
    "https://user:pw@gmail.com./a",
    "https://mail.google.com:badport/x",
  ]) {
    const parts = linkify(`see ${u} end`);
    const joined = parts.map((p) => (typeof p === "string" ? p : p.label)).join("");
    assert.doesNotMatch(joined, /mail\.google|gmail/i, u);
  }
  const ok = linkify("https://a:b@ok.test/p");
  assert.ok(ok.every((p) => typeof p === "string"));
  assert.doesNotMatch(ok.join(""), /a:b/);
});

test("anchorId guard: only [a-z0-9-] up to 64 chars, otherwise a harmless fallback", () => {
  assert.equal(anchorId("task-7"), "task-7");
  assert.equal(anchorId("email-abcd1234"), "email-abcd1234");
  for (const bad of ['x" onclick="alert(1)', "Task-7", "a b", "", "a".repeat(65), "<s>", "a#b", "ü"]) {
    assert.equal(anchorId(bad), "x", bad);
  }
  const html = renderReportHtml({
    ...REPORT,
    groups: [{ goalName: "g", tasks: [{ ...REPORT.groups[0].tasks[0], anchor: 'x" onclick="alert(1)', emailAnchor: "<bad>" }] }],
    emails: [],
    needsAnswer: [],
  });
  assert.doesNotMatch(html, /onclick|<bad>/);
});

test("route passes the link creator and the app access check into the report loader", () => {
  const handler = fs.readFileSync(path.join(process.cwd(), "lib", "client-report", "handlers.ts"), "utf8");
  assert.match(handler, /createdBy:\s*link\.created_by/);
  assert.match(handler, /canReadThread:\s*deps\.canReadThread/);
  const src = fs.readFileSync(path.join(process.cwd(), "app", "report", "[token]", "route.ts"), "utf8");
  assert.match(src, /canReadThread:\s*userCanReadThread/);
  assert.match(src, /import \{ userCanReadThread \} from "@\/lib\/email-inbox\/server"/);
});

test("dates column: three dates in short format, dash when missing, request date not in the asked label", () => {
  const html = renderReportHtml(REPORT);
  assert.match(html, /<dt>Requested<\/dt><dd>Dec\. 12th, 2026<\/dd>/);
  assert.match(html, /<dt>Created<\/dt><dd>Dec\. 13th, 2026<\/dd>/);
  assert.match(html, /<dt>Completed<\/dt><dd>Dec\. 14th, 2026<\/dd>/);
  // second fixture task has no dates at all: three dashes
  assert.equal((html.match(/<dd>&mdash;<\/dd>/g) ?? []).length, 3);
  // The "What you asked" heading no longer carries a date.
  assert.doesNotMatch(html, /What you asked<\/a> \(see email\)[^<]*&middot;/);
  assert.doesNotMatch(html, /What you asked[^<]*12 December/);
});

test("grid class selection: seven columns (incl. approvals) only when some request has a blocker, else six with no reserved cell", () => {
  const withBlocker = { ...REPORT, needsAnswer: [REPORT.groups[0].tasks.find((t) => t.blocker)!] };
  const html = renderReportHtml(withBlocker);
  assert.match(html, /<main class="has-need">/);
  const rows = html.match(/<li class="task[^"]*"[\s\S]*?<\/li>/g) ?? [];
  assert.equal(rows.length, 2);
  for (const r of rows) assert.equal((r.match(/<div class="cell/g) ?? []).length, 7, "seven cells per row");
  assert.match(rows[0], /class="cell spacer" aria-hidden="true"/);
  assert.match(rows[1], /Needs your answer/);
  assert.match(REPORT_CSS, /\.has-need \.task\{grid-template-columns:minmax\(12rem,1\.1fr\) 9\.5rem minmax\(0,1\.4fr\) minmax\(0,1\.4fr\) 11\.5rem minmax\(0,1fr\) 10\.5rem\}/);

  const noBlockers = {
    ...REPORT, needsAnswer: [],
    groups: REPORT.groups.map((g) => ({ ...g, tasks: g.tasks.map((t) => ({ ...t, blocker: null })) })),
  };
  const plain = renderReportHtml(noBlockers);
  assert.doesNotMatch(plain.replace(/<style>[\s\S]*?<\/style>/, ""), /has-need|class="cell spacer"|Needs your answer/);
  for (const r of plain.match(/<li class="task[^"]*"[\s\S]*?<\/li>/g) ?? []) assert.equal((r.match(/<div class="cell/g) ?? []).length, 6, "six cells per row");
  assert.match(REPORT_CSS, /\.task\{grid-template-columns:minmax\(12rem,1\.1fr\) 9\.5rem minmax\(0,1\.5fr\) minmax\(0,1\.5fr\) 11\.5rem 10\.5rem;/);
});

test("source-email back-links are a wrapping flex list with separators, never one nowrap run", () => {
  const html = renderReportHtml(REPORT);
  assert.match(html, /<ul class="backlist"><li><a href="#task-1">/);
  assert.doesNotMatch(html, /<p class="back">/);
  assert.match(REPORT_CSS, /\.backlist\{display:flex;flex-wrap:wrap;gap:/);
  assert.match(REPORT_CSS, /\.backlist li\{min-width:0;max-width:100%;overflow-wrap:anywhere\}/);
  assert.doesNotMatch(REPORT_CSS, /\.back a\{[^}]*nowrap/);
  assert.match(REPORT_CSS, /main\{[^}]*min-width:0;overflow-wrap:anywhere/);
});
