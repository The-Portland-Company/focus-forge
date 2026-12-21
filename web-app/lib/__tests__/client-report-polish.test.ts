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
  assert.equal(t.requestedAt, null); // labelled request day wins
  assert.equal(t.requestedOn, "2026-12-12");
});

test("closeHref is always hash-only and CSS hides an open modal once a row is targeted", () => {
  assert.equal(closeHref({ anchor: "task-1" } as never), "#task-1");
  assert.match(REPORT_CSS, /body:has\(\.task:target,\.email:target\) \.modal\.is-open\{display:none\}/);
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
    '<span class="idb idc" tabindex="0" title="Copy ID">#9F3C2A1B</span>',
    '<a class="plk" href="?done=1"',
    '<span>Hours on the front page</span>',
    '<div class="did">Hours shown.</div>',
    "<dt>Requested</dt><dd>Dec. 12th, 2026</dd>",
    "<dt>Task created</dt><dd>Dec. 12th, 2026 1:06 PM</dd>",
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
  assert.match(m, /<p class="subj"><span class="idb idc" tabindex="0" title="Copy ID">#9F3C2A1B<\/span><span class="sr">[^<]*<\/span><a class="plk" href="\?done=1" aria-label="Link to this item: Hours on the front page"[^>]*><svg/);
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
