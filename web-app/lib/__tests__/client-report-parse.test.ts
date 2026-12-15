/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { parseTaskDescription, taskNumberFromTitle, parseGoalThreadId } from "../client-report/parse";
import { buildReport, sanitizeEmailBody, pickMessage, loadClientReport, type EmailSourceMessage } from "../client-report/build";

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
  assert.ok((parseTaskDescription(`REQUEST #1\nPROOF: ${"a".repeat(5000)}`).proof ?? "").length <= 2000);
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
  assert.deepEqual(
    [...keys].sort(),
    ["anchor", "askedOn", "blocker", "clientWording", "emailAnchor", "percent", "proof", "status", "title"],
  );
});

const T1 = "d9a6205a-18ea-4f02-be01-c8cda6ed6add";
const T2 = "11111111-2222-3333-4444-555555555555";

test("multi-line labelled values are kept until the next label or a blank line", () => {
  const p = parseTaskDescription(
    [
      "REQUEST #4 (R, 2026-12-12)",
      'Client wording: "line one',
      'line two"',
      "PROOF: first",
      "  second line",
      "- third line",
      "Model: SONNET",
      "this unlabelled tail must not leak",
      "BLOCKER: ask one",
      "ask two",
      "",
      "Internal: secret note",
      "more internal",
    ].join("\n"),
  );
  assert.equal(p.clientWording, "line one\nline two");
  assert.equal(p.proof, "first\nsecond line\n- third line");
  assert.equal(p.blocker, "ask one\nask two");
  assert.ok(!JSON.stringify(p).includes("must not leak"));
  assert.ok(!JSON.stringify(p).includes("secret"));
});

test("thread reference comes only from a labelled line", () => {
  assert.equal(parseTaskDescription(`REQUEST #1\nSource email: https://x.test (Forge thread ${T1})`).threadId, T1);
  assert.equal(parseTaskDescription(`REQUEST #1\nForge thread: ${T2}`).threadId, T2);
  // Bare id in prose or under an unknown label is not a reference.
  assert.equal(parseTaskDescription(`REQUEST #1\nNotes: see Forge thread ${T1}`).threadId, null);
  assert.equal(parseTaskDescription(`REQUEST #1\nPROOF: Forge thread ${T1}`).threadId, null);
  assert.equal(parseTaskDescription(`REQUEST #1\nSource email: https://x.test (no id here)`).threadId, null);
  assert.equal(
    parseGoalThreadId(`Source: Ricky email, 2026-12-12. Gmail: https://x . Forge thread ${T1} (whole thread)`),
    T1,
  );
});

test("leading #N number parsing and sorting within a group", () => {
  assert.equal(taskNumberFromTitle("#12 Foo"), 12);
  assert.equal(taskNumberFromTitle("Foo #12"), null);
  const mk = (name: string) => ({
    name,
    description: name.startsWith("no number") ? 'Client wording: "x"' : "REQUEST #1",
    completed: false,
    goal_id: "g",
    parent_id: null,
  });
  const r = buildReport({
    projectName: "P",
    goals: [{ id: "g", name: "G" }],
    tasks: [mk("#10 ten"), mk("#2 two"), mk("no number"), mk("#1 one"), mk("#2 two again")],
  });
  assert.deepEqual(r.groups[0].tasks.map((t) => t.title), ["#1 one", "#2 two", "#2 two again", "#10 ten", "no number"]);
  assert.deepEqual(r.groups[0].tasks.map((t) => t.anchor), ["task-1", "task-2", "task-2-2", "task-10", "task-x3"]);
});

test("email body: quoted history, attribution and addresses are removed", () => {
  const body = [
    "Thanks, please email me at ricky@example.com or call.",
    "",
    "On Sat, Dec 12, 2026 at 1:08 PM Ricky Klontz <rickyklontz@gmail.com>",
    "wrote:",
    "> quoted owner text",
    "More hidden",
  ].join("\n");
  const out = sanitizeEmailBody(body);
  assert.equal(out, "Thanks, please email me at [email hidden] or call.");
  assert.ok(!/@|quoted|hidden text/.test(out.replace("[email hidden]", "")));
  assert.equal(sanitizeEmailBody("a\n> q\nb"), "a\nb");
  assert.equal(sanitizeEmailBody("hi\n-----Original Message-----\nsecret"), "hi");
});

const msg = (id: string, threadId: string, at: string): EmailSourceMessage => ({
  id, threadId, subject: "Re: Notes ricky@x.com", body: `body ${id} a@b.co`, at, sender: "Ricky Klontz",
});

test("pickMessage matches by asked date, else latest before, else earliest", () => {
  const ms = [msg("a", T1, "2026-12-12T19:00:00Z"), msg("b", T1, "2026-12-13T15:00:00Z"), msg("c", T1, "2026-12-14T15:00:00Z")];
  assert.equal(pickMessage(ms, "2026-12-14")?.id, "c");
  assert.equal(pickMessage(ms, "2026-12-12")?.id, "a");
  assert.equal(pickMessage(ms, "2026-12-13")?.id, "b");
  assert.equal(pickMessage(ms, "2026-12-20")?.id, "c");
  assert.equal(pickMessage(ms, "2026-01-01")?.id, "a");
  assert.equal(pickMessage([], "2026-12-12"), null);
});

test("email sections: one per linked message, back-links, unreferenced threads never shown", () => {
  const task = (name: string, extra: string) => ({
    name, description: `REQUEST #1 (R, 2026-12-12)\nClient wording: "x"\n${extra}`, completed: true, goal_id: "g", parent_id: null,
  });
  const r = buildReport({
    projectName: "P",
    goals: [{ id: "g", name: "G", description: null }],
    tasks: [
      task("#2 two", `Source email: https://x (Forge thread ${T1})`),
      task("#1 one", `Source email: https://x (Forge thread ${T1})`),
      task("#3 three", ""), // no thread reference
    ],
    emailMessages: [
      msg("m1", T1, "2026-12-12T19:00:00Z"),
      msg("m2", T1, "2026-12-14T15:00:00Z"),
      msg("other", T2, "2026-12-12T10:00:00Z"), // thread nobody references
    ],
  });
  assert.equal(r.emails.length, 1);
  const e = r.emails[0];
  assert.equal(e.date, "2026-12-12");
  assert.equal(e.sender, "Ricky Klontz");
  assert.ok(!/@/.test(e.subject + e.body));
  assert.deepEqual(e.tasks.map((t) => t.anchor), ["task-1", "task-2"]);
  const tasks = r.groups[0].tasks;
  assert.equal(tasks[0].emailAnchor, e.anchor);
  assert.equal(tasks[1].emailAnchor, e.anchor);
  assert.equal(tasks[2].emailAnchor, null);
  assert.ok(!JSON.stringify(r).includes("other"));
});

test("a goal-level thread reference is inherited by tasks without their own", () => {
  const r = buildReport({
    projectName: "P",
    goals: [{ id: "g", name: "G", description: `Source: x. Forge thread ${T1}` }],
    tasks: [{ name: "#1 a", description: "REQUEST #1 (R, 2026-12-12)", completed: false, goal_id: "g", parent_id: null }],
    emailMessages: [msg("m1", T1, "2026-12-12T19:00:00Z")],
  });
  assert.equal(r.emails.length, 1);
});

test("loader fetches only referenced threads, inbound only, explicit columns (no addresses)", async () => {
  const calls: any[] = [];
  const tables: Record<string, any[]> = {
    projects: [{ name: "P" }],
    goals: [{ id: "g", name: "G", description: null }],
    tasks: [
      { name: "#1 a", description: `REQUEST #1 (R, 2026-12-12)\nSource email: https://x (Forge thread ${T1})`, completed: false, goal_id: "g", parent_id: null },
      { name: "internal", description: `Source email: https://x (Forge thread ${T2})`, completed: false, goal_id: "g", parent_id: null },
    ],
    email_messages: [{ id: "m1", thread_id: T1, subject: "S", body_text: "hello", sent_at: "2026-12-12T19:00:00Z", received_at: null, created_at: "2026-12-12T19:00:00Z" }],
    email_participants: [{ message_id: "m1", display_name: "Ricky Klontz" }],
  };
  const admin = {
    from(table: string) {
      const q: any = {
        select(cols: string) { calls.push({ table, cols }); return q; },
        eq(c: string, v: unknown) { calls.push({ table, eq: [c, v] }); return q; },
        is() { return q; }, order() { return q; }, limit() { return q; },
        in(c: string, v: unknown) { calls.push({ table, in: [c, v] }); return q; },
        maybeSingle: async () => ({ data: tables[table][0], error: null }),
        then(res: any) { return Promise.resolve({ data: tables[table], error: null }).then(res); },
      };
      return q;
    },
  };
  const r = await loadClientReport(admin, "p1");
  assert.ok(r);
  const msgCall = calls.find((c) => c.table === "email_messages" && c.in);
  assert.deepEqual(msgCall.in, ["thread_id", [T1]]); // T2 is on an unlabelled-task, not shown, so not fetched
  assert.ok(calls.some((c) => c.table === "email_messages" && c.eq?.[0] === "direction" && c.eq?.[1] === "inbound"));
  assert.ok(calls.some((c) => c.table === "email_participants" && c.eq?.[1] === "from"));
  for (const c of calls.filter((x) => x.cols && x.table.startsWith("email_"))) {
    assert.doesNotMatch(c.cols, /email_address|raw_headers|body_html|metadata_json|\*/);
  }
  assert.equal(r!.emails.length, 1);
  assert.equal(r!.emails[0].sender, "Ricky Klontz");
});
