import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildReport } from "../client-report/build";
import { renderReportHtml, REPORT_CSS, REPORT_CSS_HASH, closeHref } from "../client-report/render";
import { formatPrettyDay, formatPrettyStamp, formatPrettyWhen, ordinal, shortTaskId } from "../client-report/dates";
import { SSS_HOST } from "../client-report/proof";

const T = "11111111-1111-4111-8111-111111111111";
const ID = "9f3c2a1b-7d4e-4b8a-9c0d-123456789abc";
const VID = `https://${SSS_HOST}/watch/u/client1/ab12cd34.mp4`;
const strip = (h: string) => h.replace(/<style>[\s\S]*?<\/style>/, "");

function report(extra = "", completed = true) {
  return buildReport({
    projectName: "P", scrub: false, now: new Date("2026-12-20T12:00:00Z"),
    goals: [{ id: "g", name: "B", description: `Forge thread: ${T}` }],
    tasks: [{
      id: ID, name: "#1 Hours on the front page", completed, goal_id: "g", parent_id: null,
      created_at: "2026-12-12T21:06:00Z", completed_at: "2026-12-13T21:06:00Z",
      description: `REQUEST #1 (Dana, 2026-12-12)\nClient wording: "Display opening hours"\nSTATUS: Done. 100%.\nPROOF: Hours shown.\nProof video: ${VID} | Hours\n  1. Open the page\n${extra}`,
    }],
    emailMessages: [{ id: "m1", threadId: T, subject: "Notes", body: "Hi\n- Display opening hours", at: "2026-12-12T20:00:00Z", sender: "Dana Reed", provider: "gmail" }],
  });
}

test("ordinals: 1st 2nd 3rd 4th, teens are th, 21st 22nd 23rd 31st", () => {
  const got = [1, 2, 3, 4, 10, 11, 12, 13, 14, 21, 22, 23, 30, 31].map(ordinal);
  assert.deepEqual(got, ["1st", "2nd", "3rd", "4th", "10th", "11th", "12th", "13th", "14th", "21st", "22nd", "23rd", "30th", "31st"]);
});

test("pretty date: 'Jan. 1st, 2026' and 'Jan. 1st, 2026 1:06 PM' in America/Los_Angeles", () => {
  assert.equal(formatPrettyDay("2026-01-01"), "Jan. 1st, 2026");
  assert.equal(formatPrettyDay("2026-05-03"), "May 3rd, 2026");
  assert.equal(formatPrettyDay("2026-09-22"), "Sep. 22nd, 2026");
  assert.equal(formatPrettyDay("2026-02-30"), "");
  assert.equal(formatPrettyDay(null), "");
  assert.equal(formatPrettyStamp("2026-01-01T21:06:00Z"), "Jan. 1st, 2026 1:06 PM"); // 13:06 PST
  assert.equal(formatPrettyStamp("2026-07-01T07:00:00Z"), "Jul. 1st, 2026 12:00 AM"); // midnight PDT
  assert.equal(formatPrettyStamp("2026-12-13T07:59:00Z"), "Dec. 12th, 2026 11:59 PM"); // day boundary uses LA
  for (const bad of [null, undefined, "", "junk"]) assert.equal(formatPrettyStamp(bad as never), "");
  // timestamp wins; plain day is the fallback (labelled overrides carry no time)
  assert.equal(formatPrettyWhen("2026-01-01T21:06:00Z", "2026-01-01"), "Jan. 1st, 2026 1:06 PM");
  assert.equal(formatPrettyWhen(null, "2026-01-01"), "Jan. 1st, 2026");
  assert.equal(formatPrettyWhen(null, null), "");
});

test("short task id: first 8 characters of the Forge id, uppercased", () => {
  assert.equal(shortTaskId(ID), "9F3C2A1B");
  assert.equal(shortTaskId(""), "");
  assert.equal(shortTaskId(undefined), "");
});

test("build keeps exact timestamps unless a labelled day override wins", () => {
  const t = report().groups[0].tasks[0];
  assert.equal(t.createdAt, "2026-12-12T21:06:00Z");
  assert.equal(t.completedAt, "2026-12-13T21:06:00Z");
  assert.equal(t.requestedAt, "2026-12-12T20:00:00Z"); // labelled day matches the message day, so the time shows
  assert.equal(t.requestedOn, "2026-12-12");
});

test("closeHref is always hash-only and CSS hides an open modal once a row is targeted", () => {
  assert.equal(closeHref({ anchor: "task-1" } as never), "#task-1");
  assert.match(REPORT_CSS, /body:has\(:target\) \.modal\.is-open:not\(:target\):not\(:has\(:target\)\)\{display:none\}/);
  assert.match(REPORT_CSS, /body:has\(\.task:target,\.email:target\):has\(\.modal\.is-open\)\{overflow:auto\}/);
  const html = strip(renderReportHtml(report(), { done: "1" }));
  assert.match(html, /<li class="task s-done" id="task-1">/); // the :target the CSS keys on
  assert.doesNotMatch(html, /href="\?#/);
});

test("zero-JS and CSP hash stay intact", () => {
  const html = renderReportHtml(report(), { done: "1" });
  assert.doesNotMatch(strip(html), /<script|\son[a-z]+=/i);
  assert.equal(REPORT_CSS_HASH, `sha256-${createHash("sha256").update(REPORT_CSS, "utf8").digest("base64")}`);
  assert.ok(html.includes(`<style>${REPORT_CSS}</style>`));
});

test("done modal header: title, subject, ID badge, description, dates row; no Done badge; Completed wears the badge", () => {
  const html = strip(renderReportHtml(report(), { done: "1" }));
  const m = /<div class="modal is-open" id="done-task-1"[\s\S]*?<div class="panes">/.exec(html)![0];
  const order = [
    'What was done</h2>',
    '<span class="idw ctl"><span class="idb idc" tabindex="0" aria-label="Task ID"',
    '<a class="plk" href="?done=1"',
    '<span>Hours on the front page</span>',
    '<div class="did">Hours shown.</div>',
    "<dt>Requested</dt><dd>Dec. 12th, 2026 12:00 PM</dd>",
    "<dt>Created</dt><dd>Dec. 12th, 2026 1:06 PM</dd>",
    '<dt>Completed</dt><dd><span class="pill s-done">Dec. 13th, 2026 1:06 PM</span></dd>',
  ].map((s) => m.indexOf(s));
  assert.ok(order.every((i) => i >= 0), JSON.stringify(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order, "header reads top to bottom in the requested order");
  assert.doesNotMatch(m, />Done</);
  // the fabricated per-report "#1" is not the badge text
  assert.doesNotMatch(m, /class="idb"[^>]*>#1</);
  // dates are no longer in the body panes
  const body = html.slice(html.indexOf('<div class="panes">', html.indexOf('id="done-task-1"')));
  assert.doesNotMatch(body.slice(0, body.indexOf('<div class="modal') < 0 ? undefined : body.indexOf('<div class="modal')), /<dl class="dates/);
});

test("done modal: id left of the title-permalink, X close, email pane left, themed email, resizable, zero-JS", () => {
  const html = strip(renderReportHtml(report(), { done: "1" }));
  const m = /<div class="modal is-open" id="done-task-1"[\s\S]*$/.exec(html)![0];
  assert.match(m, /<h2 class="dh" id="done-task-1-t"><svg[^>]*aria-hidden="true"[\s\S]*?<\/svg>What was done<\/h2>/);
  assert.match(m, /<p class="subj"><span class="idw ctl"><span class="idb idc" tabindex="0" aria-label="Task ID" aria-describedby="tip-id-task-1">#<\/span><span class="tip idtip" role="tooltip" id="tip-id-task-1">9f3c2a1b-7d4e-4b8a-9c0d-123456789abc<\/span><\/span><a class="plk" href="\?done=1" aria-label="Link to this item: Hours on the front page"[^>]*><svg/);
  assert.doesNotMatch(m, /Link to this item<\/a>/);
  assert.match(m, /<a class="close x" href="#task-1" aria-label="Close" title="Close"><svg/);
  assert.doesNotMatch(m, />Close</);
  assert.match(m, /<a class="backdrop" href="#task-1"/);
  assert.ok(m.indexOf('<div class="left"><div class="ecard"') > 0, "email card is the left pane");
  assert.ok(m.indexOf('<div class="left">') < m.indexOf('<div class="right">'));
  assert.match(m.slice(m.indexOf('<div class="right">')), /<iframe|<img/);
  assert.match(REPORT_CSS, /\.modal \.sheet\.wide\{[^}]*resize:both;overflow:auto\}/);
  assert.match(REPORT_CSS, /\.idc\{cursor:pointer;user-select:all/);
  const ecss = REPORT_CSS.slice(REPORT_CSS.indexOf(".ecard{display:block"), REPORT_CSS.indexOf(".chips{"));
  assert.doesNotMatch(ecss, /#(fafafa|202124|3c4043|5f6368|dadce0|e8eaed)\b/i, "email card uses theme tokens, not hardcoded light colours");
  assert.match(ecss, /background:var\(--card\)/);
  assert.doesNotMatch(strip(html), /<script|\son[a-z]+=/i);
});

test("task description appears once in the done modal (header only), not under the video", () => {
  const withDupCaption = buildReport({
    projectName: "P", scrub: false, now: new Date("2026-12-20T12:00:00Z"), goals: [],
    tasks: [{ id: ID, name: "#1 Hours", completed: true, goal_id: null, parent_id: null, description: `REQUEST #1 (D, 2026-12-12)\nClient wording: "x y z"\nPROOF: Hours shown.\nProof video: ${VID} | Hours shown.` }],
  });
  const html = strip(renderReportHtml(withDupCaption, { done: "1" }));
  const modal = /<div class="modal is-open" id="done-task-1"[\s\S]*$/.exec(html)![0];
  assert.equal((modal.match(/>Hours shown\.</g) ?? []).length, 1);
  assert.doesNotMatch(modal, /<p class="cap">/);
});

test("list row shows the badge with the real task id; anchors and the gate are unchanged", () => {
  const html = strip(renderReportHtml(report()));
  assert.match(html, /<h3><a href="#task-1"><span class="idb" title="Task ID">#9F3C2A1B<\/span> Hours on the front page<\/a><\/h3>/);
  assert.match(html, /<span class="pill s-done">Done<\/span>/); // the list keeps the Done pill
  assert.match(html, /<dt>Completed<\/dt><dd>Dec\. 13th, 2026 1:06 PM<\/dd>/);
  assert.match(html, /href="#dmk-task-1"[^>]*>What was done/);
});

test("proof shows without a click and the email card keeps a top-right open icon", () => {
  const html = strip(renderReportHtml(report()));
  assert.doesNotMatch(html, /Load the proof/);
  const m = /<div class="modal" id="done-task-1"[\s\S]*$/.exec(html)![0];
  assert.match(m, /<iframe src="[^"]+"[^>]*loading="lazy"/);
  assert.match(m, /<h3 class="stt">Steps in this video<\/h3>/);
  assert.match(html, /<div class="ecard"><a class="eopen" href="\?ask=1" aria-label="Open full email" title="Open full email"><svg/);
});

test("done modal: '#' only with full id tooltip; Created label; sheet fits content; no overflow offenders", () => {
  const html = strip(renderReportHtml(report(), { done: "1" }));
  assert.doesNotMatch(html, /Task created/);
  assert.match(html, /<dt>Created<\/dt>/);
  assert.doesNotMatch(html, /<span class="idb idc"[^>]*>#9F/);
  assert.match(REPORT_CSS, /\.idw:hover \.tip,\.idw:focus-within \.tip/);
  assert.doesNotMatch(REPORT_CSS, /100vw(?!\s*-)/); // only clamped uses like calc(100vw - 3rem)
  assert.doesNotMatch(REPORT_CSS, /\.sheet\.wide\{height:calc/);
  assert.match(REPORT_CSS, /\.modal \.sheet\.wide\{[^}]*height:auto[^}]*resize:both/);
  assert.match(REPORT_CSS, /\.modal \.sheet\{[^}]*max-height:calc\(100dvh - 2rem\)/);
  // hidden approval tips must not extend past the right-most column
  assert.match(REPORT_CSS, /@media \(min-width:64rem\)\{[\s\S]*?\.appr \.tip\{left:auto;right:0\}/);
});

test("email modal: jump is an icon-only link with a tooltip; labelled day overrides keep the matching timestamp", () => {
  const html = strip(renderReportHtml(report(), { ask: "1" } as never));
  const m = /<div class="modal[^"]*" id="ask-task-1"[\s\S]*?<\/h2>/.exec(html);
  assert.ok(m, "email modal rendered");
  {
    assert.match(m[0], /<a class="jmp" href="#mk-task-1" aria-label="Jump to the report's highlighted request\."/);
    assert.match(html, /role="tooltip" id="mk-task-1-jt">Jump to the report&#39;s highlighted request\./);
    assert.doesNotMatch(m[0], /Jump to your request/);
    assert.doesNotMatch(html, /class="jump" href="#mk-task-1"/);
  }
  // override day equal to the real timestamp's LA day keeps the time
  const t = report().groups[0].tasks[0];
  assert.equal(t.createdAt, "2026-12-12T21:06:00Z");
  const r2 = buildReport({
    projectName: "P", scrub: false, now: new Date("2026-12-20T12:00:00Z"),
    goals: [{ id: "g", name: "B", description: `Forge thread: ${T}` }],
    tasks: [{ id: ID, name: "#1 X", completed: true, goal_id: "g", parent_id: null,
      created_at: "2026-12-12T21:06:00Z", completed_at: "2026-12-13T21:06:00Z",
      description: `REQUEST #1 (Dana, 2026-12-12)\nCreated: 2026-12-12\nCompleted: 2026-12-13\nSTATUS: Done. 100%.\nPROOF: ok\n` }],
    emailMessages: [{ id: "m1", threadId: T, subject: "Notes", body: "Hi", at: "2026-12-12T20:00:00Z", sender: "Dana Reed", provider: "gmail" }],
  }).groups[0].tasks[0];
  assert.equal(r2.requestedAt, "2026-12-12T20:00:00Z");
  assert.equal(r2.createdAt, "2026-12-12T21:06:00Z");
  assert.equal(r2.completedAt, "2026-12-13T21:06:00Z");
});

test("done modal opens for a done task with a writeup but NO proof video; stale is-open modal hides on any other hash", () => {
  const html = strip(renderReportHtml(buildReport({
    projectName: "P", scrub: false, now: new Date("2026-12-20T12:00:00Z"),
    goals: [{ id: "g", name: "B", description: `Forge thread: ${T}` }],
    tasks: [{ id: ID, name: "#1 OGMEMBER coupon", completed: true, goal_id: "g", parent_id: null,
      created_at: "2026-12-12T21:06:00Z", completed_at: "2026-12-13T21:06:00Z",
      description: `REQUEST #1 (Dana, 2026-12-12)\nClient wording: "Display opening hours"\nSTATUS: Done. 100%.\nPROOF: Coupon added.\n` }],
    emailMessages: [{ id: "m1", threadId: T, subject: "Notes", body: "Hi\n- Display opening hours", at: "2026-12-12T20:00:00Z", sender: "Dana Reed", provider: "gmail" }],
  }), {}));
  assert.match(html, /<a href="#(?:done|dmk)-task-1" aria-haspopup="dialog">What was done<\/a>/);
  assert.doesNotMatch(html, /\(see proof\)/);
  assert.match(html, /<div class="modal" id="done-task-1"/);
  assert.match(html, /No proof video was attached/);
  assert.doesNotMatch(html, /<iframe/);
  assert.ok(REPORT_CSS.includes("body:has(:target) .modal.is-open:not(:target):not(:has(:target)){display:none}"));
  assert.ok(REPORT_CSS.includes("body:has(.task:target,.email:target):has(.modal.is-open){overflow:auto}"));
});

test("Cause line renders as a badge at the bottom of the LEFT pane (under the email card), not in the header", () => {
  const mk = (extra: string) => strip(renderReportHtml(buildReport({
    projectName: "P", scrub: false, now: new Date("2026-12-20T12:00:00Z"),
    goals: [{ id: "g", name: "B", description: `Forge thread: ${T}` }],
    tasks: [{ id: ID, name: "#1 X", completed: true, goal_id: "g", parent_id: null,
      created_at: "2026-12-12T21:06:00Z", completed_at: "2026-12-13T21:06:00Z",
      description: `REQUEST #1 (Dana, 2026-12-12)\nClient wording: "Display opening hours"\nSTATUS: Done. 100%.\nPROOF: Fixed the sharing.\n  Cause: one browser copy was shared by every club.\n${extra}` }],
    emailMessages: [{ id: "m1", threadId: T, subject: "Notes", body: "Hi\n- Display opening hours", at: "2026-12-12T20:00:00Z", sender: "Dana Reed", provider: "gmail" }],
  }), { done: "1" }));
  const html = mk("");
  const m = /<div class="modal is-open" id="done-task-1"[\s\S]*$/.exec(html)![0];
  const head = m.slice(0, m.indexOf('<div class="panes">'));
  assert.doesNotMatch(head, /one browser copy/);
  assert.match(head, /<div class="did">Fixed the sharing\.<\/div>/);
  const left = m.slice(m.indexOf('<div class="left">'), m.indexOf('<div class="right">'));
  assert.match(left, /<div class="did cause"><strong>Cause<\/strong> one browser copy was shared by every club\.<\/div><\/div>$/);
  assert.ok(left.indexOf('class="ecard"') < left.indexOf('class="did cause"'));
  // no Cause line, no badge
  const none = strip(renderReportHtml(report(), { done: "1" }));
  assert.doesNotMatch(none, /did cause/);
});

test("TPC approval toggle uses the inline data-URI logo image; CSP img-src allows data:", async () => {
  const html = strip(renderReportHtml(report(), { done: "1" }));
  const head = html.slice(html.indexOf('<div class="mappr">'));
  assert.match(head, /<img class="ic tpcl" src="data:image\/png;base64,[A-Za-z0-9+/=]{1000,}"/);
  assert.ok(/data:image\/png;base64,([A-Za-z0-9+/=]+)/.exec(head)![1].length < 8000, "logo stays small");
  const { REPORT_HEADERS } = await import("../client-report/headers");
  assert.match(REPORT_HEADERS["Content-Security-Policy"], /img-src [^;]*data:/);
  assert.match(REPORT_HEADERS["Content-Security-Policy"], /script-src 'none'/);
});
