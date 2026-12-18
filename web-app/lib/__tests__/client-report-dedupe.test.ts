/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { buildReport } from "../client-report/build";
import { renderReportHtml, closeHref } from "../client-report/render";

const T1 = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1";
const T2 = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2";
const src = (thread: string, title: string, lines: string[]) =>
  `Forge thread: ${thread}\nSource text: ${title}\n${lines.map((l) => `  ${l}`).join("\n")}`;
const task = (n: number, goal: string, wording: string) => ({
  name: `#${n} T`, completed: false, goal_id: goal, parent_id: null, created_at: "2026-12-12T00:00:00Z", completed_at: null,
  description: `REQUEST #${n} (R, 2026-12-12)\nClient wording: "${wording}"`,
});
const msg = (id: string, thread: string, body: string) => ({ id, threadId: thread, subject: "S " + id, body, at: "2026-12-12T20:00:00Z", sender: "Ann" });

function build(goals: { id: string; name: string; description: string }[], tasks: ReturnType<typeof task>[], emailMessages: ReturnType<typeof msg>[]) {
  return buildReport({ projectName: "P", scrub: false, now: new Date("2026-12-20T12:00:00Z"), goals, tasks, emailMessages });
}
const notes = (r: ReturnType<typeof build>, i = 0) => r.emails[i].sections.filter((s) => s.kind === "notes");

test("dedupe: a fully duplicated second notes block is omitted, heading included", () => {
  const lines = ["- Alpha point one", "- Beta point two"];
  const r = build(
    [{ id: "g1", name: "A", description: src(T1, "Rows 1-14", lines) }, { id: "g2", name: "B", description: src(T1, "Rows 15-20", lines) }],
    [task(1, "g1", "Alpha point one"), task(2, "g2", "Beta point two")],
    [msg("m1", T1, "hello")],
  );
  const n = notes(r);
  assert.equal(n.length, 1);
  assert.equal(n[0].text, "- Alpha point one\n- Beta point two");
  assert.equal(JSON.stringify(r.emails[0].sections).match(/Beta point two/g)!.length, 1);
});

test("dedupe: partial overlap keeps the unique lines in place and drops the repeats", () => {
  const r = build(
    [
      { id: "g1", name: "A", description: src(T1, "Rows 1-14", ["- one", "- two", "- three"]) },
      { id: "g2", name: "B", description: src(T1, "Rows 15-20", ["- two", "- three", "- four", "- five"]) },
    ],
    [task(1, "g1", "one"), task(2, "g2", "four")],
    [msg("m1", T1, "hello")],
  );
  const n = notes(r);
  assert.deepEqual(n.map((s) => s.heading), ["Rows 1-14", "Rows 15-20"]);
  assert.equal(n[0].text, "- one\n- two\n- three");
  assert.equal(n[1].text, "- four\n- five");
});

test("dedupe: lines differing only by whitespace or case are duplicates; substantive differences stay", () => {
  const r = build(
    [
      { id: "g1", name: "A", description: src(T1, "First", ["- Budget   numbers erased"]) },
      { id: "g2", name: "B", description: src(T1, "Second", ["-  budget numbers ERASED", "- Budget numbers erased again"]) },
    ],
    [task(1, "g1", "Budget numbers erased"), task(2, "g2", "again")],
    [msg("m1", T1, "hello")],
  );
  const n = notes(r);
  assert.equal(n[0].text, "- Budget   numbers erased");
  assert.equal(n[1].text, "- Budget numbers erased again");
});

test("dedupe: lines repeated from the body are dropped from notes, the body stays whole", () => {
  const body = "Intro line\n- Shared bullet\nIntro line";
  const r = build(
    [{ id: "g1", name: "A", description: src(T1, "Notes", ["- shared bullet", "- Own bullet"]) }],
    [task(1, "g1", "Own bullet")],
    [msg("m1", T1, body)],
  );
  assert.equal(r.emails[0].sections[0].text, r.emails[0].body);
  assert.equal(r.emails[0].body.includes("Intro line\n- Shared bullet\nIntro line"), true);
  assert.equal(notes(r)[0].text, "- Own bullet");
});

test("dedupe: blank runs left by removals collapse and ends are trimmed", () => {
  const r = build(
    [
      { id: "g1", name: "A", description: src(T1, "First", ["- a"]) },
      { id: "g2", name: "B", description: src(T1, "Second", ["- a", "", "", "- b", "", "- a", "", "- c", ""]) },
    ],
    [task(1, "g1", "a"), task(2, "g2", "b")],
    [msg("m1", T1, "hello")],
  );
  const t = notes(r)[1].text;
  assert.equal(t, "- b\n\n- c");
});

test("dedupe: identical lines in two different emails are each kept", () => {
  const lines = ["- Same line everywhere"];
  const r = build(
    [{ id: "g1", name: "A", description: src(T1, "N1", lines) }, { id: "g2", name: "B", description: src(T2, "N2", lines) }],
    [task(1, "g1", "Same line everywhere"), task(2, "g2", "Same line everywhere")],
    [msg("m1", T1, "one"), msg("m2", T2, "two")],
  );
  assert.equal(r.emails.length, 2);
  for (let i = 0; i < 2; i++) assert.equal(notes(r, i)[0].text, "- Same line everywhere");
});

test("close links: in-place modals close with a hash only; the server-opened one clears the query", () => {
  assert.equal(closeHref({ anchor: "task-7" } as never), "#task-7");
  assert.equal(closeHref({ anchor: "task-7" } as never, true), "?#task-7");
  const r = build(
    [{ id: "g1", name: "A", description: src(T1, "N", ["- x"]) }],
    [task(7, "g1", "x")],
    [msg("m1", T1, "hello")],
  );
  const closed = renderReportHtml(r);
  assert.match(closed, /<a href="#(mk|ask)-task-7" aria-haspopup="dialog">What you asked<\/a>/);
  assert.doesNotMatch(closed, /href="\?#/);
  const open = renderReportHtml(r, { ask: "7" });
  assert.match(open, /<div class="modal is-open" id="ask-task-7"[\s\S]*?<a class="close" href="\?#task-7">/);
  assert.match(open, /Link to this item/);
});
