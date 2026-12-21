import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReport } from "../client-report/build";
import { renderReportHtml, REPORT_CSS } from "../client-report/render";
import { parseProofVideos, parseProofExtras, stepsAfter, MAX_STEPS, MAX_STEP_CHARS, SSS_HOST } from "../client-report/proof";
import { parseTaskDescription } from "../client-report/parse";

const V1 = `https://${SSS_HOST}/watch/u/client1/ab12cd34.mp4`;
const V2 = `https://${SSS_HOST}/watch/u/client1/ef56gh78.mp4`;
const IMG = `https://${SSS_HOST}/s/u/client1/img12345.png`;
const strip = (h: string) => h.replace(/<style>[\s\S]*?<\/style>/, "");

const DESC = [
  "REQUEST #1 (Dana, 2026-12-12)",
  'Client wording: "Display opening hours"',
  "STATUS: Done. 100%.",
  "PROOF: Hours shown.",
  `Proof video: ${V1} | Hours survive refresh | source: agent-swarm`,
  "  1. Open the home page",
  "  2) Look at the header",
  "  - The hours show beside the logo",
  "  The footer repeats them",
  `Proof video: ${V2} | Second device`,
  "  1. Sign in on the second device",
  `Proof image: ${IMG} | Table`,
  "  1. The weekend rows are red",
  "BLOCKER: none",
].join("\n");

test("steps: indented lines under the Proof video line, markers dropped, order kept", () => {
  const [a, b] = parseProofVideos(DESC);
  assert.deepEqual(a.steps, ["Open the home page", "Look at the header", "The hours show beside the logo", "The footer repeats them"]);
  assert.deepEqual(b.steps, ["Sign in on the second device"]); // associated with the right video
  assert.deepEqual(parseProofExtras(DESC)[0].steps, ["The weekend rows are red"]);
});

test("caption and source still parse when step lines follow", () => {
  const [a, b] = parseProofVideos(DESC);
  assert.equal(a.caption, "Hours survive refresh");
  assert.equal(a.source, "agent-swarm");
  assert.equal(b.caption, "Second device");
  assert.equal(b.source, null);
});

test("steps end at a blank line, a flush-left line or the next proof line; no indent means no steps", () => {
  assert.deepEqual(stepsAfter(["Proof video: x", "  one", "", "  two"], 0), ["one"]);
  assert.deepEqual(stepsAfter(["Proof video: x", "  one", "flush", "  two"], 0), ["one"]);
  assert.deepEqual(stepsAfter(["Proof video: x", "  one", "  Proof video: y", "  two"], 0), ["one"]);
  assert.deepEqual(stepsAfter(["Proof video: x", "1. not indented"], 0), []);
  assert.deepEqual(stepsAfter(["Proof video: x", " one space"], 0), []);
  assert.deepEqual(stepsAfter(["Proof video: x", "\ttab step"], 0), ["tab step"]);
  assert.deepEqual(parseProofVideos(`Proof video: ${V1}`)[0].steps, []);
});

test("caps: 30 steps, 160 characters each, empty steps skipped", () => {
  const lines = ["Proof video: x", ...Array.from({ length: 45 }, (_, i) => `  ${i + 1}. step ${i + 1}`)];
  const steps = stepsAfter(lines, 0);
  assert.equal(steps.length, MAX_STEPS);
  assert.equal(steps[29], "step 30");
  assert.equal(stepsAfter(["Proof video: x", `  1. ${"y".repeat(500)}`], 0)[0].length, MAX_STEP_CHARS);
  assert.deepEqual(stepsAfter(["Proof video: x", "  1.   ", "  2. real"], 0), ["real"]);
});

test("steps never leak into the PROOF text or other fields", () => {
  const p = parseTaskDescription(DESC);
  assert.equal(p.proof, "Hours shown.");
  assert.equal(p.blocker, null);
});

function report(desc: string) {
  return buildReport({
    projectName: "L", scrub: false, now: new Date("2026-12-20T12:00:00Z"),
    goals: [], tasks: [{ name: "#1 Hours", completed: true, goal_id: null, parent_id: null, created_at: "2026-12-12T00:00:00Z", completed_at: null, description: desc }],
  });
}

test("render: the list sits under the selected video and caption; switching the chooser switches the list", () => {
  const r = report(DESC);
  const one = strip(renderReportHtml(r, { done: "1", proof: { anchor: "task-1", index: 0 } }));
  assert.match(one, /<p class="cap">Hours survive refresh<\/p><div class="steps"><h3 class="stt">Steps in this video<\/h3><ol><li>Open the home page<\/li><li>Look at the header<\/li><li>The hours show beside the logo<\/li><li>The footer repeats them<\/li><\/ol><\/div><a class="open"/);
  assert.doesNotMatch(one, /Sign in on the second device/);
  const two = strip(renderReportHtml(r, { done: "1", proof: { anchor: "task-1", index: 1 } }));
  assert.match(two, /<li>Sign in on the second device<\/li>/);
  assert.doesNotMatch(two, /Open the home page/);
  const img = strip(renderReportHtml(r, { done: "1", proof: { anchor: "task-1", index: 2 } }));
  assert.match(img, /Steps in this image[\s\S]*<li>The weekend rows are red<\/li>/);
  // no selection: the FIRST video and its steps show by default, never the other proofs'
  const dflt = strip(renderReportHtml(r));
  assert.match(dflt, /<li>Open the home page<\/li>/);
  assert.doesNotMatch(dflt, /Sign in on the second device|The weekend rows are red/);
});

test("render: a video without steps shows no list", () => {
  const html = strip(renderReportHtml(report(`REQUEST #1 (D, 2026-12-12)\nClient wording: "x y z"\nProof video: ${V1} | Cap`), { done: "1", proof: { anchor: "task-1", index: 0 } }));
  assert.doesNotMatch(html, /class="steps"|Steps in this/);
});

test("render: steps are escaped plain text, never markup or links", () => {
  const d = `REQUEST #1 (D, 2026-12-12)\nClient wording: "x y z"\nProof video: ${V1} | Cap\n  1. <script>alert(1)</script> & "q"\n  2. see https://evil.example/x and <a href="javascript:1">go</a>`;
  const html = strip(renderReportHtml(report(d), { done: "1", proof: { anchor: "task-1", index: 0 } }));
  const list = /<div class="steps">[\s\S]*?<\/ol>/.exec(html)![0];
  assert.doesNotMatch(list, /<script|<a |<img/);
  assert.match(list, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;q&quot;/);
  assert.match(list, /see https:\/\/evil\.example\/x and &lt;a href=&quot;javascript:1&quot;&gt;go&lt;\/a&gt;/);
});

test("css: numbered list with readable line height, scrolls with the pane", () => {
  assert.match(REPORT_CSS, /\.steps ol\{[^}]*list-style:decimal/);
  assert.match(REPORT_CSS, /\.steps li\{[^}]*line-height:1\.6/);
});
