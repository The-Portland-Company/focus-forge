/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { parseTaskDescription, taskNumberFromTitle, parseGoalThreadId } from "../client-report/parse";
import { buildReport, sanitizeEmailBody, pickMessage, htmlToText, MAX_EMAILS, type EmailSourceMessage } from "../client-report/build";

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

test("multi-line values continue only when indented or inside an open quote", () => {
  const p = parseTaskDescription(
    [
      "REQUEST #4 (R, 2026-12-12)",
      'Client wording: "line one',
      'line two"',
      "PROOF: first",
      "  second line",
      "  - third line",
      "this flush-left internal note must not leak",
      "BLOCKER: ask one",
      "    ask two",
      "",
      "Internal: secret note",
      "  indented after blank must not leak",
    ].join("\n"),
  );
  assert.equal(p.clientWording, "line one\nline two");
  assert.equal(p.proof, "first\nsecond line\n- third line");
  assert.equal(p.blocker, "ask one\nask two");
  assert.ok(!JSON.stringify(p).includes("must not leak"));
  assert.ok(!JSON.stringify(p).includes("secret"));
});

test("an internal note directly under a labelled line is not appended", () => {
  const p = parseTaskDescription(
    "REQUEST #5\nPROOF: Shipped the fix.\nInternal: client is slow to pay, do not mention\nBLOCKER: none\nsee also the private doc",
  );
  assert.equal(p.proof, "Shipped the fix.");
  assert.ok(!JSON.stringify(p).includes("slow to pay"));
  assert.ok(!JSON.stringify(p).includes("private doc"));
  // Unlabelled and unindented text straight under the label too:
  const q = parseTaskDescription("REQUEST #5\nPROOF: Shipped.\nNote to self: bill extra");
  assert.equal(q.proof, "Shipped.");
  const r = parseTaskDescription("REQUEST #5\nPROOF: Shipped.\nbill the client extra for this");
  assert.equal(r.proof, "Shipped.");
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

test("forwarded markers, signatures, phones and street addresses are removed", () => {
  assert.equal(sanitizeEmailBody("Hello\n\nBegin forwarded message:\nFrom: x\nsecret"), "Hello");
  assert.equal(sanitizeEmailBody("Hello\n---------- Forwarded message ---------\nsecret"), "Hello");
  assert.equal(sanitizeEmailBody("Please fix it.\n\n-- \nRicky\n208-555-1234"), "Please fix it.");
  assert.equal(sanitizeEmailBody("Please fix it.\n\nThanks,\nRicky Klontz\nCoach\n12 Main Street\nCoeur d'Alene, ID 83814"), "Please fix it.");
  assert.equal(sanitizeEmailBody("Sent from my iPhone"), "");
  const out = sanitizeEmailBody("Call me on (208) 555-1234 or +1 208 555 9876 about 2026-12-12 and 12345.\n1234 Elm Avenue\nBoise, ID 83702\nok");
  assert.ok(!/555|Elm|83702/.test(out), out);
  assert.match(out, /\[phone hidden\]/);
  assert.match(out, /2026-12-12/); // dates are not phone numbers
  // A mid-message "Thanks" with real content after it is kept.
  assert.match(sanitizeEmailBody(["Thanks", "l1", "l2", "l3", "l4", "l5", "l6", "l7"].join("\n")), /l7/);
});

test("HTML-only mail becomes text; tags dropped, entities decoded once, quotes removed", () => {
  const html =
    '<div dir="ltr">Hi &amp; welcome<br>second&nbsp;line &lt;b&gt;not bold&lt;/b&gt; &#65;</div><script>alert(1)</script>' +
    '<div class="gmail_quote"><blockquote>quoted owner text</blockquote></div>';
  const text = htmlToText(html);
  assert.match(text, /Hi & welcome\nsecond line <b>not bold<\/b> A/);
  assert.ok(!/alert|quoted/.test(text));
  const r = buildReport({
    projectName: "P",
    goals: [{ id: "g", name: "G", description: `Forge thread ${T1}` }],
    tasks: [{ name: "#1 a", description: "REQUEST #1 (R, 2026-12-12)\nSource: x. Forge thread " + T1, completed: false, goal_id: "g", parent_id: null }],
    emailMessages: [{ id: "h1", threadId: T1, subject: "S", body: "", bodyHtml: html, at: "2026-12-12T10:00:00Z", sender: "R" }],
  });
  assert.match(r.emails[0].body, /Hi & welcome/);
});

test("caps: oversize messages are omitted whole; extra emails beyond the cap drop oldest-first-kept", () => {
  const huge = "word ".repeat(10000); // > 20000 chars
  const r1 = buildReport({
    projectName: "P",
    goals: [{ id: "g", name: "G", description: `Source: x. Forge thread ${T1}` }],
    tasks: [{ name: "#1 a", description: "REQUEST #1 (R, 2026-12-12)", completed: false, goal_id: "g", parent_id: null }],
    emailMessages: [{ id: "big", threadId: T1, subject: "S", body: huge, at: "2026-12-12T10:00:00Z", sender: "R" }],
  });
  assert.equal(r1.emails.length, 0);
  assert.equal(r1.groups[0].tasks[0].emailAnchor, null);

  const n = MAX_EMAILS + 5;
  const tasks = Array.from({ length: n }, (_, i) => ({
    name: `#${i + 1} t`, description: `REQUEST #${i + 1} (R, 2026-01-${String((i % 28) + 1).padStart(2, "0")})`, completed: false, goal_id: "g", parent_id: null,
  }));
  const msgs = Array.from({ length: n }, (_, i) => ({
    id: `m${i}`, threadId: T1, subject: "S", body: `body ${i}`, at: `2026-01-${String((i % 28) + 1).padStart(2, "0")}T00:00:${String(i).padStart(2, "0")}Z`, sender: "R",
  }));
  const run = () => buildReport({ projectName: "P", goals: [{ id: "g", name: "G", description: `Source: x. Forge thread ${T1}` }], tasks, emailMessages: msgs });
  const a = run();
  assert.ok(a.emails.length <= MAX_EMAILS);
  assert.deepEqual(a.emails.map((e) => e.anchor), run().emails.map((e) => e.anchor)); // deterministic
  const keptAnchors = new Set(a.emails.map((e) => e.anchor));
  for (const t of a.groups[0].tasks) assert.ok(t.emailAnchor === null || keptAnchors.has(t.emailAnchor));
  for (const e of a.emails) assert.ok(e.body.length > 0); // no half-rendered message
});

test("an unclosed quote ends at the first blank line; the tail never publishes", () => {
  const p = parseTaskDescription('REQUEST #1\nClient wording: "Need X\n\ninternal: pw hunter2\nmore secret');
  assert.equal(p.clientWording, '"Need X');
  assert.ok(!JSON.stringify(p).includes("hunter2"));
  assert.ok(!JSON.stringify(p).includes("secret"));
});

test("an unclosed quote ends at the next known label", () => {
  const p = parseTaskDescription('REQUEST #1\nClient wording: "Need X\nstill part\nPROOF: done\nBLOCKER: none');
  assert.equal(p.clientWording, '"Need X\nstill part');
  assert.equal(p.proof, "done");
});

test("quote line cap: never closing within 12 lines keeps only the first line", () => {
  const body = Array.from({ length: 30 }, (_, i) => `leak line ${i}`).join("\n");
  const p = parseTaskDescription(`REQUEST #1\nClient wording: "opening\n${body}`);
  assert.equal(p.clientWording, '"opening');
  assert.ok(!JSON.stringify(p).includes("leak"));
  // A properly closed quote within the cap is kept whole.
  const ok = parseTaskDescription('REQUEST #1\nClient wording: "a\nb\nc"');
  assert.equal(ok.clientWording, "a\nb\nc");
});

test("sign-off drops name/title/company lines and PO box lines", () => {
  const long = ["Please fix it.", "", "Best,", "Ricky Klontz", "Coach", "NIVBC", "208 555 1234", "PO Box 123", "extra1", "extra2", "extra3"].join("\n");
  const out = sanitizeEmailBody(long);
  assert.ok(!/Ricky|Coach|NIVBC|PO Box|Best/.test(out), out);
  assert.match(out, /Please fix it\./);
  assert.equal(sanitizeEmailBody("Hello\nPO Box 99\nbye"), "Hello\nbye");
});
