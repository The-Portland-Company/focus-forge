/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { laDay, isIsoDay, formatShortDay } from "../client-report/dates";
import { parseTaskDescription } from "../client-report/parse";
import { buildReport } from "../client-report/build";

test("laDay uses America/Los_Angeles across the day boundary and DST", () => {
  assert.equal(laDay("2026-12-13T07:59:59Z"), "2026-12-12"); // 23:59 PST
  assert.equal(laDay("2026-12-13T08:00:00Z"), "2026-12-13"); // 00:00 PST
  assert.equal(laDay("2026-07-01T06:59:59Z"), "2026-06-30"); // 23:59 PDT
  assert.equal(laDay("2026-07-01T07:00:00Z"), "2026-07-01");
  assert.equal(laDay("2026-12-12T19:08:28+00:00"), "2026-12-12");
  assert.equal(laDay("2026-12-12T23:30:00-05:00"), "2026-12-12"); // 20:30 PST, offset input
  for (const bad of [null, undefined, "", "junk", "2026-13-40T00:00:00Z"]) assert.equal(laDay(bad as any), null);
});

test("short format and strict ISO validation", () => {
  assert.equal(formatShortDay("2026-12-12"), "12 Dec 2026");
  assert.equal(formatShortDay("2026-01-05"), "5 Jan 2026");
  assert.equal(formatShortDay("2026-02-30"), "");
  assert.equal(formatShortDay(null), "");
  assert.ok(isIsoDay("2026-02-28"));
  for (const bad of ["2026-2-8", "2026-02-30", "26-02-02", "2026-12-12T00:00:00Z", "12/12/2026", " 2026-12-12", 20261212, null]) {
    assert.equal(isIsoDay(bad), false, String(bad));
  }
});

test("Created/Completed overrides: strict ISO only, junk ignored, default-deny label rules", () => {
  const p = parseTaskDescription("REQUEST #1\nCreated: 2026-12-12\nCompleted: 2026-12-14.");
  assert.equal(p.createdOn, "2026-12-12");
  assert.equal(p.completedOn, "2026-12-14");
  for (const junk of ["yesterday", "2026-13-01", "2026-02-30", "12/12/2026", "2026-12-12 and then some", "2026-12-12T10:00:00Z", "<b>2026-12-12</b>", ""]) {
    const q = parseTaskDescription(`REQUEST #1\nCreated: ${junk}\nCompleted: ${junk}`);
    assert.equal(q.createdOn, null, junk);
    assert.equal(q.completedOn, null, junk);
  }
  // Not a label line: flush-left unlabelled text never counts.
  assert.equal(parseTaskDescription("REQUEST #1\nPROOF: x\n2026-12-12").createdOn, null);
  assert.equal(parseTaskDescription("REQUEST #1\nNote: Created: 2026-12-12").createdOn, null);
});

const mk = (extra: Record<string, unknown>, desc = "REQUEST #1 (R, 2026-12-12)") => buildReport({
  projectName: "P",
  goals: [{ id: "g", name: "G" }],
  tasks: [{ name: "#1 a", description: desc, completed: false, goal_id: "g", parent_id: null, ...extra }],
}).groups[0].tasks[0];

test("task dates: created from timestamp, overrides win, not-done has no completed date", () => {
  const done = mk({ completed: true, created_at: "2026-12-15T05:00:00Z", completed_at: "2026-12-15T20:00:00Z" });
  assert.equal(done.requestedOn, "2026-12-12");
  assert.equal(done.createdOn, "2026-12-14"); // 21:00 PST the day before
  assert.equal(done.completedOn, "2026-12-15");

  const over = mk(
    { completed: true, created_at: "2026-12-15T05:00:00Z", completed_at: "2026-12-15T20:00:00Z" },
    "REQUEST #1 (R, 2026-12-12)\nCreated: 2026-12-12\nCompleted: 2026-12-14",
  );
  assert.equal(over.createdOn, "2026-12-12");
  assert.equal(over.completedOn, "2026-12-14");

  // Junk override falls back to the timestamp.
  const junk = mk({ completed: true, created_at: "2026-12-15T20:00:00Z", completed_at: "2026-12-15T20:00:00Z" }, "REQUEST #1\nCreated: soon");
  assert.equal(junk.createdOn, "2026-12-15");

  // Not done: dash even if a stale timestamp or a Completed override exists.
  const open = mk({ completed: false, completed_at: "2026-12-15T20:00:00Z" }, "REQUEST #1\nCompleted: 2026-12-14");
  assert.equal(open.completedOn, null);

  // No data at all: nulls (rendered as dashes).
  const none = mk({});
  assert.equal(none.createdOn, null);
  assert.equal(none.completedOn, null);
});

test("requested falls back to the linked email's Los Angeles day when no request date is labelled", () => {
  const T = "d9a6205a-18ea-4f02-be01-c8cda6ed6add";
  const r = buildReport({
    projectName: "P",
    goals: [{ id: "g", name: "G", description: `Source: x. Forge thread ${T}` }],
    tasks: [{ name: "#1 a", description: "Client wording: x", completed: false, goal_id: "g", parent_id: null }],
    emailMessages: [{ id: "m", threadId: T, subject: "S", body: "hi", at: "2026-12-13T05:00:00Z", sender: "R" }],
  });
  assert.equal(r.groups[0].tasks[0].requestedOn, "2026-12-12");
  assert.equal(r.emails[0].date, "2026-12-12");
});

test("Report generated uses the Los Angeles day (not UTC) and the same short format", async () => {
  const { renderReportHtml } = await import("../client-report/render");
  // 2026-12-16 03:30 UTC is still 15 Dec in Los Angeles.
  const r = buildReport({ projectName: "P", goals: [], tasks: [], now: new Date("2026-12-16T03:30:00Z") });
  assert.equal(r.generatedOn, "2026-12-15");
  assert.match(renderReportHtml(r), /Report generated 15 Dec 2026/);
});
