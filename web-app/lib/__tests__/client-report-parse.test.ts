/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { parseTaskDescription } from "../client-report/parse";
import { buildReport } from "../client-report/build";

const REAL = [
  "REQUEST #6 (Ricky, 2026-12-12)",
  'Client wording: "Need to add option to cancel subscription and delete account"',
  "Source email: https://mail.google.com/mail/?authuser=x#all/thread-f:1 (Forge thread abc)",
  'STATUS: Done, re-verified. 100%.',
  'PROOF: One combined control in Settings.',
  "BLOCKER: none",
].join("\n");

test("parses the real labelled format", () => {
  const p = parseTaskDescription(REAL);
  assert.equal(p.isClientRequest, true);
  assert.equal(p.requestNumber, 6);
  assert.equal(p.askedOn, "2026-12-12");
  assert.equal(p.clientWording, "Need to add option to cancel subscription and delete account");
  assert.equal(p.percent, 100);
  assert.equal(p.proof, "One combined control in Settings.");
  assert.equal(p.blocker, null);
});

test("the source email line and its link are never parsed", () => {
  const p = parseTaskDescription(REAL);
  assert.ok(!JSON.stringify(p).includes("mail.google.com"));
  assert.ok(!JSON.stringify(p).includes("Forge thread"));
});

test("a real blocker is captured; none variants are not", () => {
  assert.equal(parseTaskDescription("REQUEST #1\nBLOCKER: Need a number from Ricky.").blocker, "Need a number from Ricky.");
  for (const v of ["none", "None.", "N/A", "-", ""]) {
    assert.equal(parseTaskDescription(`REQUEST #1\nBLOCKER: ${v}`).blocker, null, v);
  }
});

test("tolerates case, bullets, bold, CRLF and curly quotes", () => {
  const p = parseTaskDescription(
    "- **Request** #3 (A, 2026-01-02)\r\n* client wording: “Hello there”\r\n- status - in progress 40 %\r\n- Proof: ok\r\n",
  );
  assert.equal(p.requestNumber, 3);
  assert.equal(p.askedOn, "2026-01-02");
  assert.equal(p.clientWording, "Hello there");
  assert.equal(p.percent, 40);
  assert.equal(p.proof, "ok");
});

test("unlabelled text is default-denied", () => {
  const p = parseTaskDescription(
    "Internal: client is difficult\nModel: SONNET. STATUS: DONE.\nRequested by someone\nSecret: hunter2",
  );
  assert.equal(p.isClientRequest, false);
  assert.equal(p.proof, null);
  assert.equal(p.clientWording, null);
  assert.ok(!JSON.stringify(p).includes("hunter2"));
  assert.ok(!JSON.stringify(p).includes("difficult"));
});

test("null, empty and non-string input are safe", () => {
  assert.equal(parseTaskDescription(null).isClientRequest, false);
  assert.equal(parseTaskDescription("").isClientRequest, false);
  assert.equal(parseTaskDescription(42 as unknown as string).isClientRequest, false);
});

test("invalid dates are ignored and fields are length-capped", () => {
  assert.equal(parseTaskDescription("REQUEST #1 (x, 2026-13-45)").askedOn, null);
  assert.ok((parseTaskDescription(`REQUEST #1\nPROOF: ${"a".repeat(5000)}`).proof ?? "").length <= 800);
});

test("buildReport groups by goal, maps status, whitelists fields, hides unlabelled tasks", () => {
  const report = buildReport({
    projectName: "VarCentral",
    now: new Date("2026-12-15T10:00:00Z"),
    goals: [
      { id: "g1", name: "Notes 12/12" },
      { id: "g2", name: "Notes 12/14" },
    ],
    tasks: [
      { name: "#6 Cancel", description: REAL, completed: true, goal_id: "g1", parent_id: null },
      {
        name: "#13 Phone",
        description: "REQUEST #13 (R, 2026-12-12)\nClient wording: \"swap\"\nSTATUS: Half done. 50%.\nBLOCKER: Need a business number.",
        completed: false,
        goal_id: "g1",
        parent_id: null,
      },
      { name: "#20 Todo", description: "REQUEST #20 (R, 2026-12-14)", completed: false, goal_id: "g2", parent_id: null },
      { name: "Internal chore", description: "just notes, no labels", completed: false, goal_id: "g1", parent_id: null },
      { name: "Subtask", description: REAL, completed: false, goal_id: "g1", parent_id: "x" },
      { name: "Orphan", description: "REQUEST #99", completed: false, goal_id: "gone", parent_id: null },
    ],
  });
  assert.equal(report.generatedOn, "2026-12-15");
  assert.equal(report.total, 4);
  assert.equal(report.done, 1);
  assert.deepEqual(report.groups.map((g) => g.goalName), ["Notes 12/12", "Notes 12/14", "Other requests"]);
  assert.deepEqual(report.groups[0].tasks.map((t) => t.status), ["done", "waiting"]);
  assert.equal(report.groups[1].tasks[0].status, "todo");
  assert.equal(report.needsAnswer.length, 1);
  assert.equal(report.needsAnswer[0].blocker, "Need a business number.");
  assert.ok(!JSON.stringify(report).includes("Internal chore"));
  assert.ok(!JSON.stringify(report).includes("Subtask"));
  const keys = new Set(report.groups.flatMap((g) => g.tasks.flatMap((t) => Object.keys(t))));
  assert.deepEqual([...keys].sort(), ["askedOn", "blocker", "clientWording", "percent", "proof", "status", "title"]);
});
