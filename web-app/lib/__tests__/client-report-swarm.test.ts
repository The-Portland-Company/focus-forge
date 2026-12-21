import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReport } from "../client-report/build";
import { renderReportHtml, parseOpenState, openQuery, statusPill, REPORT_CSS } from "../client-report/render";
import { REPORT_HEADERS } from "../client-report/headers";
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
  assert.doesNotMatch(run, /ov-video|ov-image|<iframe|<img (?!class="ic tpcl")/);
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

test("CSP: img-src is the Snap Shoot Share origin plus data: for the inline TPC logo (Agent Swarm is not listed)", () => {
  const csp = REPORT_HEADERS["Content-Security-Policy"];
  assert.equal((csp.match(/img-src [^;]*/g) ?? [])[0], `img-src ${SSS_ORIGIN} data:`);
  assert.doesNotMatch(csp, /agentswarmapp|theportlandcompany/);
  assert.match(csp, /frame-src https:\/\/snap-shoot-share/);
});

// ---- one status pill ------------------------------------------------------------------

test("Done pill is green everywhere: row and modals use the same pill class set", () => {
  const html = strip(renderReportHtml(report(`Proof video: ${VID}`), { done: "1" }));
  // The list row keeps the Done pill; the modal has none and shows the Completed date in the same green pill.
  const pills = html.match(/<span class="pill s-done">Done<\/span>/g) ?? [];
  assert.equal(pills.length, 1, `Done pills: ${pills.length}`);
  const modal = /<div class="modal is-open" id="done-task-1"[\s\S]*?<div class="panes">/.exec(html)![0];
  assert.doesNotMatch(modal, />Done</);
  assert.match(modal, /<dt>Completed<\/dt><dd><span class="pill s-done">[^<]*20\d\d[^<]*<\/span><\/dd>/);
  // Pill colours are theme tokens now; the dark set keeps the original green/amber/orange.
  assert.match(REPORT_CSS, /\.pill\.s-done\{background:var\(--p-done-bg\);border-color:var\(--p-done-bd\);color:var\(--p-done-fg\)\}/);
  assert.match(REPORT_CSS, /--p-done-bg:#052e16;--p-done-bd:#166534;--p-done-fg:#4ade80/);
  assert.match(REPORT_CSS, /--p-prog-fg:#fbbf24/);
  assert.match(REPORT_CSS, /--p-wait-fg:#fb923c/);
  assert.doesNotMatch(REPORT_CSS, /\.s-done \.pill/);
  const r = report("");
  assert.equal(statusPill(r.groups[0].tasks[0]), '<span class="pill s-done">Done</span>');
});

// ---- email card ---------------------------------------------------------------------

// The card up to (not including) its own closing tag: it is followed by .right, .panes, .sheet, .modal.
const card = (html: string) => /<div class="ecard">[\s\S]*?(?=<\/div><\/div><div class="right">)/.exec(html)![0];

test("email card: Gmail label only for a Gmail mailbox; shows the full transcript with the request marked; no address", () => {
  const gm = strip(renderReportHtml(report(`Proof video: ${VID}`, { provider: "gmail" })));
  const c = card(gm);
  assert.match(c, /Email &middot; Gmail/);
  assert.match(c, /<svg class="gm"/);
  assert.match(c, /<span class="av" aria-hidden="true">D<\/span>/);
  assert.match(c, /<strong>Dana Reed<\/strong>/);
  assert.match(c, /<p class="esub">Notes for the app<\/p>/);
  // the whole message, scrollable, with this request highlighted under a done-modal id
  assert.match(c, /<div class="etx" tabindex="0" role="region" aria-label="Full email: Notes for the app">/);
  assert.match(c, /- Other thing/);
  assert.match(c, /Hi\n/);
  assert.match(c, /<mark id="dmk-task-1">Display opening hours on the front page<\/mark>/);
  assert.match(c, /<a class="eo" href="#dmk-task-1">Jump to your request<\/a>/);
  // the open-full-email link is a compact icon pinned top-right of the card, not a bottom text link
  assert.match(c, /^<div class="ecard"><a class="eopen" href="\?ask=1" aria-label="Open full email" title="Open full email"><svg[^>]*aria-hidden="true"/);
  assert.doesNotMatch(c, /Open full email &rsaquo;/);
  assert.match(REPORT_CSS, /\.ecard \.eopen\{position:absolute;top:\.5rem;right:\.5rem/);
  assert.doesNotMatch(c, /@|<img|http/);
  // ids stay unique across the page: the ask modal keeps mk-, the done transcript uses dmk-
  assert.equal((gm.match(/id="mk-task-1"/g) ?? []).length, 1);
  assert.equal((gm.match(/id="dmk-task-1"/g) ?? []).length, 1);
  for (const provider of [null, "imap_smtp", "microsoft"]) {
    const other = card(strip(renderReportHtml(report(`Proof video: ${VID}`, { provider }))));
    assert.doesNotMatch(other, /Gmail|class="gm"/, String(provider));
    assert.match(other, /<p class="eh">Email<\/p>/);
  }
});

test("transcript is the same rendering as the full-email modal, scrolls in a bounded region, and opens at the mark", () => {
  const html = strip(renderReportHtml(report(`Proof video: ${VID}`)));
  assert.match(REPORT_CSS, /\.ecard \.etx\{max-height:22rem;overflow:auto/);
  assert.match(REPORT_CSS, /\.ecard mark\{[^}]*scroll-margin-top/);
  // every opener of the done modal carries the transcript mark fragment
  assert.match(html, /href="#dmk-task-1"[^>]*>What was done/);
  assert.match(html, /<a class="jump" href="\?done=1&amp;proof=task-1\.0#dmk-task-1">See what was done<\/a>/);
  // the same body text appears in the ask modal and in the card
  const ask = /<div class="mbody">([\s\S]*?)<\/div><\/div><\/div>/.exec(html)![1];
  const inCard = /<div class="etx"[^>]*>([\s\S]*?<\/div>)(?:<\/div>){3}<div class="right">/.exec(html)![1];
  assert.equal(ask.replace(/id="mk-/g, 'id="X-') + "</div>", inCard.replace(/id="dmk-/g, 'id="X-'));
});

test("page weight: past the budget only the server-selected done modal carries the transcript", () => {
  const T2 = "22222222-2222-4222-8222-222222222222";
  const big = Array.from({ length: 380 }, (_, i) => `  - filler line ${i} of text that makes it long`).join("\n");
  const tasks = Array.from({ length: 30 }, (_, i) => ({
    name: `#${i + 1} Task ${i + 1}`, completed: true, goal_id: "g", parent_id: null, created_at: "2026-12-12T00:00:00Z", completed_at: "2026-12-13T00:00:00Z",
    description: `REQUEST #${i + 1} (D, 2026-12-12)\nClient wording: "Display opening hours on the front page"\nSTATUS: Done. 100%.\nProof video: ${VID}`,
  }));
  const r = buildReport({ projectName: "L", scrub: false, now: new Date("2026-12-20T12:00:00Z"),
    goals: [{ id: "g", name: "B", description: `Forge thread: ${T2}\nSource text: Notes.docx\n${big}\n  - Display opening hours on the front page` }], tasks,
    emailMessages: [{ id: "m", threadId: T2, subject: "S", body: "Hello", at: "2026-12-12T20:00:00Z", sender: "Dana", provider: "gmail" }] });
  const none = strip(renderReportHtml(r));
  const full = (h: string) => (h.match(/<div class="etx"/g) ?? []).length;
  assert.ok(full(none) >= 1 && full(none) < 30, `no query: ${full(none)} transcripts`);
  assert.ok(none.length < 3_500_000);
  // regression: over budget, every in-page "#id" link (openers included) must resolve to an element id
  const ids = new Set([...none.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const dead = [...none.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]).filter((id) => !ids.has(id));
  assert.deepEqual([...new Set(dead)], [], "dead :target links");
  assert.ok((none.match(/href="#done-task-\d+"[^>]*>What was done/g) ?? []).length >= 1, "excerpt-card openers fall back to the modal id");
  // a selected modal always has its transcript, even past the budget, and the opener fragment still resolves
  const sel = strip(renderReportHtml(r, { done: "30", proof: { anchor: "task-30", index: 0 } }));
  assert.match(/<div class="modal is-open" id="done-task-30"[\s\S]*$/.exec(sel)![0], /<div class="left"><div class="ecard">[\s\S]*<div class="etx"/);
  assert.match(sel, /id="dmk-task-30"/);
});

test("email card: no match falls back to the client wording without a mark; no email shows a Request card", () => {
  const nomatch = strip(renderReportHtml(report(`Proof video: ${VID}`, { wording: "Something unrelated about parking permits and gift cards" })));
  const c1 = card(nomatch);
  assert.match(c1, /<div class="ex">Something unrelated about parking permits and gift cards<\/div>/);
  assert.doesNotMatch(c1, /<mark|Jump to your request/);
  assert.doesNotMatch(nomatch, /#dmk-task-1/);
  const none = strip(renderReportHtml(report(`Proof video: ${VID}`, { email: false })));
  const c2 = /<div class="ecard"><p class="eh">Request[\s\S]*?<\/div><\/div>/.exec(none)![0];
  assert.match(c2, /<p class="eh">Request &middot; Dec\. 12th, 2026/);
  assert.match(c2, /Display opening hours on the front page/);
  assert.doesNotMatch(c2, /Gmail|class="gm"|<a /);
});

test("Agent Swarm image links must look like an image file, a run page or an artifact path", () => {
  const ok = ["https://app.agentswarmapp.com/shots/run1/step2.png", "https://app.agentswarmapp.com/runs/run_1", "https://app.agentswarmapp.com/api/artifacts/art_9", "https://app.agentswarmapp.com/api/screenshots/s_9"];
  for (const u of ok) assert.equal(parseProofExtras(`Proof image: ${u}`).length, 1, u);
  const bad = ["https://app.agentswarmapp.com/api/admin/users", "https://app.agentswarmapp.com/settings", "https://app.agentswarmapp.com/x.html", "https://app.agentswarmapp.com/api/artifacts/a/b", "https://app.agentswarmapp.com/"];
  for (const u of bad) assert.deepEqual(parseProofExtras(`Proof image: ${u}`), [], u);
});

test("email card: escapes sender, subject and text", () => {
  const r = report(`Proof video: ${VID}`);
  r.emails[0].sender = "<b>Eve</b>";
  r.emails[0].subject = '"><script>x</script>';
  const html = strip(renderReportHtml(r));
  assert.doesNotMatch(html, /<b>Eve|<script>x/);
  assert.match(html, /<span class="av" aria-hidden="true">B<\/span>/); // first letter/number of the text, never markup
  assert.doesNotMatch(html, /href="[^"]*"[^>]*><script/);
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
  assert.match(dm, /<a class="close x" href="#task-1" aria-label="Close" title="Close"><svg/);
  assert.match(dm, /<a class="backdrop" href="#task-1"/);
  assert.match(dm, /<a class="plk" href="\?done=1&amp;proof=task-1\.0" aria-label="Link to this item: [^"]*"/); // the title is the permalink
  const ask = strip(renderReportHtml(r, { ask: "1" }));
  assert.match(ask, /<div class="modal is-open" id="ask-task-1"/);
  assert.match(ask, /<a class="lti" href="\?ask=1">Link to this item<\/a>/);
  // unknown number: nothing opens
  assert.doesNotMatch(strip(renderReportHtml(r, { ask: "99", done: null })), /is-open/);
  // in-page opener links are hash-only (instant :target, no navigation)
  assert.match(closed, /href="#mk-task-1"[^>]*>What you asked/);
  assert.match(closed, /href="#dmk-task-1"[^>]*>What was done/);
  assert.doesNotMatch(closed, /href="\?(?:ask|done)=[^"]*"[^>]*aria-haspopup/);
  // a modal not opened by the server closes with a hash only
  assert.match(closed, /<a class="close" href="#task-1">Close<\/a>/);
  assert.doesNotMatch(closed, /class="(?:close|backdrop)" href="\?#/);
  assert.doesNotMatch(done, /class="(?:close|backdrop)" href="\?#/);
});
