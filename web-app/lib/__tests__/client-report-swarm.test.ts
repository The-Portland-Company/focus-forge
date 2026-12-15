import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReport } from "../client-report/build";
import { renderReportHtml, parseOpenState, openQuery, statusPill, REPORT_CSS } from "../client-report/render";
import { REPORT_HEADERS, PASSCODE_HEADERS } from "../client-report/headers";
import { parseProofVideos, parseProofExtras, splitCaptionSource, AGENT_SWARM_HOSTS, SSS_HOST, SSS_ORIGIN } from "../client-report/proof";

const T = "11111111-1111-4111-8111-111111111111";
const VID = `https://${SSS_HOST}/watch/u/client1/ab12cd34.mp4`;
const IMG = `https://${SSS_HOST}/s/u/client1/img12345.png`;
const RUN = "https://app.agentswarmapp.com/runs/run_abc123";
const strip = (h: string) => h.replace(/<style>[\s\S]*?<\/style>/, "");

function report(proofLines: string, opts: { provider?: string | null; email?: boolean; status?: "done" | "open"; wording?: string } = {}) {
  const emailOn = opts.email !== false;
  return buildReport({
    projectName: "Library app", scrub: false, now: new Date("2026-12-20T12:00:00Z"),
    goals: [{ id: "g", name: "Batch", description: emailOn ? `Forge thread: ${T}` : "" }],
    tasks: [{
      name: "#1 Hours on the front page", completed: opts.status !== "open", goal_id: "g", parent_id: null, created_at: "2026-12-12T00:00:00Z", completed_at: "2026-12-13T00:00:00Z",
      description: `REQUEST #1 (Dana, 2026-12-12)\nClient wording: "${opts.wording ?? "Display opening hours on the front page"}"\nSTATUS: Done. 100%.\nPROOF: Hours shown.\n${proofLines}`,
    }],
    emailMessages: emailOn
      ? [{ id: "m1", threadId: T, subject: "Notes for the app", body: "Hi\n- Display opening hours on the front page\n- Other thing", at: "2026-12-12T20:00:00Z", sender: "Dana Reed", provider: opts.provider === undefined ? "gmail" : opts.provider }]
      : [],
  });
}

// ---- source parsing and allow-lists -----------------------------------------------

test("source token: only the exact 'source: agent-swarm' segment counts; junk is ignored", () => {
  assert.deepEqual(splitCaptionSource("Cap | source: agent-swarm"), { caption: "Cap", source: "agent-swarm" });
  assert.deepEqual(splitCaptionSource("source: agent-swarm"), { caption: null, source: "agent-swarm" });
  for (const junk of ["Cap | source: Agent-Swarm", "Cap | source: agent-swarm2", "Cap | source: other", "Cap | source:", "Cap | sourced: agent-swarm", "source: agent-swarm | Cap"]) {
    assert.equal(splitCaptionSource(junk).source, null, junk);
  }
  assert.equal(splitCaptionSource("Cap | source: other").caption, "Cap"); // a bad source segment is dropped, not shown
  const v = parseProofVideos(`Proof video: ${VID} | Hours | source: agent-swarm`);
  assert.equal(v[0].source, "agent-swarm");
  assert.equal(v[0].caption, "Hours");
  assert.equal(parseProofVideos(`Proof video: ${VID} | Hours`)[0].source, null);
});

test("host allow-list: exact Agent Swarm hosts, https only, no userinfo, port, encoding or lookalikes", () => {
  assert.deepEqual([...AGENT_SWARM_HOSTS], ["app.agentswarmapp.com", "swarm-tester.theportlandcompany.com"]);
  const ok = parseProofExtras(`Proof run: ${RUN} | Run 1`);
  assert.deepEqual(ok.map((x) => [x.kind, x.href, x.source]), [["run", RUN, "agent-swarm"]]);
  assert.equal(parseProofExtras("Proof run: https://swarm-tester.theportlandcompany.com/s/tok_123").length, 1);
  const bad = [
    "http://app.agentswarmapp.com/runs/r1",
    "https://app.agentswarmapp.com.evil.example/runs/r1",
    "https://evilapp.agentswarmapp.com/runs/r1",
    "https://admin.agentswarmapp.com/runs/r1",
    "https://user:pw@app.agentswarmapp.com/runs/r1",
    "https://app.agentswarmapp.com:8443/runs/r1",
    "https://app.agentswarmapp.com./runs/r1",
    "https://app.agentswarmapp.com/runs/r%2F1",
    "https://app.agentswarmapp.com/runs/../admin",
    "https://app.agentswarmapp.com//runs/r1",
    "https://app.agentswarmapp.com/api/runs/r1",
    "https://evil.example/runs/r1",
  ];
  for (const u of bad) assert.deepEqual(parseProofExtras(`Proof run: ${u}`), [], u);
  // the href is rebuilt: a query string never survives
  assert.equal(parseProofExtras("Proof run: https://app.agentswarmapp.com/runs/r1?org=secret")[0].href, "https://app.agentswarmapp.com/runs/r1");
});

test("proof images: render only from Snap Shoot Share; an Agent Swarm image is a link; other hosts are dropped", () => {
  const [a] = parseProofExtras(`Proof image: ${IMG} | Hours table | source: agent-swarm`);
  assert.equal(a.src, IMG);
  assert.equal(a.source, "agent-swarm");
  const [plain] = parseProofExtras(`Proof image: ${IMG}`);
  assert.equal(plain.source, null);
  const [b] = parseProofExtras("Proof image: https://app.agentswarmapp.com/api/artifacts/art_1");
  assert.equal(b.src, null);
  assert.equal(b.source, "agent-swarm"); // implied by host
  assert.deepEqual(parseProofExtras("Proof image: https://evil.example/x.png"), []);
  assert.deepEqual(parseProofExtras(`Proof image: https://${SSS_HOST}/s/u/client1/img12345.svg`), []);
  assert.deepEqual(parseProofExtras(`Proof image: https://${SSS_HOST}/s/other/img12345.png`), []);
});

// ---- badges ------------------------------------------------------------------------

test("badge: only sourced items carry it; overlay classes sit bottom-left, above the control bar for video", () => {
  const sourced = renderReportHtml(report(`Proof video: ${VID} | One | source: agent-swarm\nProof image: ${IMG} | Two | source: agent-swarm\nProof run: ${RUN} | Three\nProof video: https://${SSS_HOST}/watch/u/client1/zz99yy88.mp4 | Four`), { done: "1", proof: { anchor: "task-1", index: 0 } });
  const body = strip(sourced);
  assert.match(body, /<svg class="sprite"[^>]*><symbol id="as-logo"/);
  // video: overlay inside the media box, pointer-events none in CSS
  assert.match(body, /<div class="mbox"><iframe[^>]*><\/iframe><span class="asb ov ov-video"><svg class="asl" aria-hidden="true" focusable="false"><use href="#as-logo"><\/use><\/svg><span>Agent Swarm<\/span><\/span><\/div>/);
  assert.match(REPORT_CSS, /\.asb\.ov\{position:absolute;left:\.5rem;pointer-events:none/);
  assert.match(REPORT_CSS, /\.asb\.ov-video\{bottom:3\.25rem\}/);
  assert.match(REPORT_CSS, /\.asb\.ov-image\{bottom:\.5rem\}/);
  // chooser: sourced entries badged (1, 2, 3), the unsourced fourth is not
  const chips = /<div class="chips">([\s\S]*?)<\/div>/.exec(body)![1];
  const entries = chips.split("</a>").filter(Boolean);
  assert.equal(entries.length, 4);
  assert.equal(entries.filter((e) => e.includes("Agent Swarm")).length, 3);
  assert.ok(!entries[1].includes("Agent Swarm") && entries[1].includes("Four")); // videos list first, then images and runs
  // image selected: overlay at bottom-left, still an <img> from the allow-listed host
  const img = strip(renderReportHtml(report(`Proof image: ${IMG} | Two | source: agent-swarm`), { done: "1", proof: { anchor: "task-1", index: 0 } }));
  assert.match(img, /<div class="mbox"><img src="https:\/\/snap-shoot-share-api[^"]*\.png" alt="[^"]*" loading="lazy"[^>]*><span class="asb ov ov-image">/);
  // run selected: inline badge, a link, no media
  const run = strip(renderReportHtml(report(`Proof run: ${RUN} | Three`), { done: "1", proof: { anchor: "task-1", index: 0 } }));
  assert.match(run, /<div class="plink"><span class="asb">[\s\S]*?<\/span><a class="open" href="https:\/\/app\.agentswarmapp\.com\/runs\/run_abc123" target="_blank" rel="noopener noreferrer">Open run in Agent Swarm<\/a><\/div>/);
  assert.doesNotMatch(run, /ov-video|ov-image|<iframe|<img /);
});

test("no badge and no sprite when nothing is from Agent Swarm", () => {
  const html = strip(renderReportHtml(report(`Proof video: ${VID} | One\nProof image: ${IMG}`), { done: "1", proof: { anchor: "task-1", index: 1 } }));
  assert.doesNotMatch(html, /Agent Swarm|as-logo|class="asb/);
});

test("escaping: captions and attacker-looking sources never become markup", () => {
  const html = strip(renderReportHtml(report(`Proof run: ${RUN} | <img src=x onerror=1> & "q"\nProof image: ${IMG} | <script>alert(1)</script> | source: agent-swarm`), { done: "1", proof: { anchor: "task-1", index: 1 } }));
  assert.doesNotMatch(html, /<script>alert|<img src=x/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test("CSP: img-src is exactly the Snap Shoot Share origin (Agent Swarm is not listed); passcode page has none", () => {
  const csp = REPORT_HEADERS["Content-Security-Policy"];
  assert.equal((csp.match(/img-src [^;]*/g) ?? [])[0], `img-src ${SSS_ORIGIN}`);
  assert.doesNotMatch(csp, /agentswarmapp|theportlandcompany/);
  assert.match(csp, /frame-src https:\/\/snap-shoot-share/);
  assert.match(PASSCODE_HEADERS["Content-Security-Policy"], /img-src 'none'/);
});

// ---- one status pill ------------------------------------------------------------------

test("Done pill is green everywhere: row and modals use the same pill class set", () => {
  const html = strip(renderReportHtml(report(`Proof video: ${VID}`), { done: "1" }));
  const pills = html.match(/<span class="pill s-done">Done<\/span>/g) ?? [];
  assert.ok(pills.length >= 2, `row and modal pills: ${pills.length}`);
  assert.match(REPORT_CSS, /\.pill\.s-done\{background:#052e16;border-color:#166534;color:#4ade80\}/);
  assert.match(REPORT_CSS, /\.pill\.s-in_progress\{[^}]*#fbbf24/);
  assert.match(REPORT_CSS, /\.pill\.s-waiting\{[^}]*#fb923c/);
  assert.doesNotMatch(REPORT_CSS, /\.s-done \.pill/);
  const r = report("");
  assert.equal(statusPill(r.groups[0].tasks[0]), '<span class="pill s-done">Done</span>');
});

// ---- email card ---------------------------------------------------------------------

test("email card: Gmail label only for a Gmail mailbox; link opens the full email modal; no address", () => {
  const gm = strip(renderReportHtml(report(`Proof video: ${VID}`, { provider: "gmail" })));
  const card = /<a class="ecard"[\s\S]*?<\/a>/.exec(gm)![0];
  assert.match(card, /href="\?ask=1"/);
  assert.match(card, /Email &middot; Gmail/);
  assert.match(card, /<svg class="gm"/);
  assert.match(card, /<span class="av" aria-hidden="true">D<\/span>/);
  assert.match(card, /<strong>Dana Reed<\/strong>/);
  assert.match(card, /Notes for the app/);
  assert.match(card, /<mark>Display opening hours on the front page<\/mark>/);
  assert.match(card, /Open full email/);
  assert.doesNotMatch(card, /@|<img|http/);
  for (const provider of [null, "imap_smtp", "microsoft"]) {
    const other = /<a class="ecard"[\s\S]*?<\/a>/.exec(strip(renderReportHtml(report(`Proof video: ${VID}`, { provider }))))![0];
    assert.doesNotMatch(other, /Gmail|class="gm"/, String(provider));
    assert.match(other, /<p class="eh">Email<\/p>/);
  }
});

test("email card: no match falls back to the client wording without a mark; no email shows a Request card", () => {
  const nomatch = strip(renderReportHtml(report(`Proof video: ${VID}`, { wording: "Something unrelated about parking permits and gift cards" })));
  const c1 = /<a class="ecard"[\s\S]*?<\/a>/.exec(nomatch)![0];
  assert.match(c1, /<div class="ex">Something unrelated about parking permits and gift cards<\/div>/);
  assert.doesNotMatch(c1, /<mark>/);
  const none = strip(renderReportHtml(report(`Proof video: ${VID}`, { email: false })));
  const c2 = /<div class="ecard">[\s\S]*?<\/div><\/div>|<div class="ecard">[\s\S]*?<\/p>[\s\S]*?<\/div>/.exec(none)![0];
  assert.match(c2, /<p class="eh">Request &middot; 12 Dec/);
  assert.match(c2, /Display opening hours on the front page/);
  assert.doesNotMatch(c2, /Gmail|class="gm"|<a /);
});

test("email card: escapes sender, subject and text", () => {
  const r = report(`Proof video: ${VID}`);
  r.emails[0].sender = "<b>Eve</b>";
  r.emails[0].subject = '"><script>x</script>';
  const html = strip(renderReportHtml(r));
  assert.doesNotMatch(html, /<b>Eve|<script>x/);
  assert.match(html, /<span class="av" aria-hidden="true">B<\/span>/); // first letter/number of the text, never markup
});

// ---- server-addressable modal state ---------------------------------------------------

test("open state: digits only; junk, markup and unknown numbers are ignored; canonical query is rebuilt", () => {
  const p = (q: string) => parseOpenState(new URLSearchParams(q));
  assert.deepEqual(p("done=7&proof=task-7.1"), { ask: null, done: "7", proof: { anchor: "task-7", index: 1 } });
  assert.deepEqual(p("ask=12"), { ask: "12", done: null, proof: null });
  assert.equal(p("ask=12&done=3").ask, null); // done wins
  for (const bad of ["x", "1a", "-1", "1.5", "%3Cscript%3E", "1234567", "", " 1"]) {
    assert.deepEqual(p(`done=${encodeURIComponent(bad)}&ask=${encodeURIComponent(bad)}`), { ask: null, done: null, proof: null }, bad);
  }
  assert.equal(openQuery(p("done=7&proof=task-7.1&evil=1")), "?done=7&proof=task-7.1");
  assert.equal(openQuery(p("ask=5&proof=task-5.1")), "?ask=5");
  assert.equal(openQuery(p("done=%22%3E%3Cscript%3E")), "");
});

test("server-rendered open modal: is-open class, close link back to the bare URL, link-to-this-item, nothing reflected", () => {
  const r = report(`Proof video: ${VID} | One`);
  const closed = strip(renderReportHtml(r));
  assert.doesNotMatch(closed, /is-open/);
  const done = strip(renderReportHtml(r, { done: "1", proof: { anchor: "task-1", index: 0 } }));
  assert.match(done, /<div class="modal is-open" id="done-task-1"/);
  assert.doesNotMatch(done, /<div class="modal is-open" id="ask-task-1"/);
  const dm = /<div class="modal is-open" id="done-task-1"[\s\S]*?<\/div><\/div><\/div><\/div>/.exec(done)![0];
  assert.match(dm, /<a class="close" href="\?#task-1">Close<\/a>/);
  assert.match(dm, /<a class="backdrop" href="\?#task-1"/);
  assert.match(dm, /<a class="lti" href="\?done=1&amp;proof=task-1\.0">Link to this item<\/a>/);
  const ask = strip(renderReportHtml(r, { ask: "1" }));
  assert.match(ask, /<div class="modal is-open" id="ask-task-1"/);
  assert.match(ask, /<a class="lti" href="\?ask=1">Link to this item<\/a>/);
  // unknown number: nothing opens
  assert.doesNotMatch(strip(renderReportHtml(r, { ask: "99", done: null })), /is-open/);
  // all in-page opener links use the shareable form
  assert.match(closed, /href="\?ask=1#mk-task-1"[^>]*>What you asked/);
  assert.match(closed, /href="\?done=1&amp;proof=task-1\.0"[^>]*>What was done/);
  assert.doesNotMatch(closed, /href="#(?:ask|done)-/);
});
