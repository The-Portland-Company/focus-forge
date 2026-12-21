/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { proofVideoKey, parseProofVideos, SSS_HOST, SSS_ORIGIN, MAX_PROOF_VIDEOS } from "../client-report/proof";
import { parseTaskDescription } from "../client-report/parse";
import { buildReport } from "../client-report/build";
import { renderReportHtml, parseProofParam, REPORT_CSS } from "../client-report/render";
import { REPORT_HEADERS } from "../client-report/headers";

const CLIENT = "78300e69-fcb1-4e2d-afa1-226d6c327a84";
const KEY = `u/${CLIENT}/o7b4bi0i.mp4`;
const WATCH = `https://${SSS_HOST}/watch/${KEY}`;
const EMBED = `https://${SSS_HOST}/e/${KEY}`;

test("allow-list: exact production host, watch and embed shapes only", () => {
  assert.equal(proofVideoKey(WATCH), KEY);
  assert.equal(proofVideoKey(EMBED), KEY);
  assert.equal(proofVideoKey(`https://${SSS_HOST}/watch/u/${CLIENT}/abcd1234.webm`), `u/${CLIENT}/abcd1234.webm`);
  assert.equal(proofVideoKey(`${WATCH}?exp=1&sig=2#t=5`), KEY); // query/hash dropped, key unchanged
});

test("allow-list rejects lookalike hosts, userinfo, trailing dot, ports, http, path tricks", () => {
  const bad = [
    `http://${SSS_HOST}/watch/${KEY}`,
    `https://${SSS_HOST}./watch/${KEY}`,
    `https://${SSS_HOST}.evil.example/watch/${KEY}`,
    `https://evil.example/${SSS_HOST}/watch/${KEY}`,
    `https://x${SSS_HOST}/watch/${KEY}`,
    `https://evil.${SSS_HOST}/watch/${KEY}`,
    `https://user@${SSS_HOST}/watch/${KEY}`,
    `https://user:pw@${SSS_HOST}/watch/${KEY}`,
    `https://${SSS_HOST}@evil.example/watch/${KEY}`,
    `https://evil.example\\@${SSS_HOST}/watch/${KEY}`,
    `https://${SSS_HOST}:8443/watch/${KEY}`,
    `https://the-portland-company.workers.dev/watch/${KEY}`,
    `https://snap-shoot-share-api.the-portland-company.workers.dev.evil.example/watch/${KEY}`,
    `https://SNAP-SHOOT-SHARE-API.the-portland-company.workers.dev.evil.example/watch/${KEY}`,
    `https://${SSS_HOST}/s/${KEY}`, // raw signed media, not the player
    `https://${SSS_HOST}/oembed?url=x`,
    `https://${SSS_HOST}/watch/../s/${KEY}`,
    `https://${SSS_HOST}/watch/u/${CLIENT}/../x.mp4`,
    `https://${SSS_HOST}/watch//u/${CLIENT}/o7b4bi0i.mp4`,
    `https://${SSS_HOST}/watch/u/${CLIENT}%2f..%2fx/o7b4bi0i.mp4`,
    `https://${SSS_HOST}/watch/u/${CLIENT}/o7b4bi0i.exe`,
    `https://${SSS_HOST}/watch/o7b4bi0i.mp4`, // not a tenant key
    `https://${SSS_HOST}/watch/u/${CLIENT}/o7b4bi0i.mp4/extra`,
    `https://${SSS_HOST}/watch/u/${CLIENT}/o7b4bi0i`,
    `https://${SSS_HOST}/watch/${KEY}"onload="x`,
    `javascript:alert(1)`, `data:text/html,<iframe>`, `//${SSS_HOST}/watch/${KEY}`, `${SSS_HOST}/watch/${KEY}`,
    "", null, undefined, 5, "https://", "https://" + "a".repeat(400),
  ];
  for (const b of bad) assert.equal(proofVideoKey(b), null, String(b));
});

test("labelled lines: repeatable, optional caption, default-deny, cap, dedupe", () => {
  const d = [
    "REQUEST #1 (R, 2026-12-12)",
    `Proof video: ${WATCH} | Budget saves after refresh`,
    `**Proof video:** https://${SSS_HOST}/e/u/${CLIENT}/zzzz9999.mp4`,
    `Proof video: ${WATCH} | duplicate is dropped`,
    "Proof video: https://evil.example/watch/x.mp4 | dropped",
    `Proof: https://${SSS_HOST}/watch/${KEY}`, // wrong label
    `Video: ${WATCH}`, // wrong label
    `see ${WATCH}`, // unlabelled
    `  Proof video: ${WATCH.replace("o7b4bi0i", "q1w2e3r4")} |  caption   with   spaces  `,
  ].join("\n");
  const v = parseProofVideos(d);
  assert.deepEqual(v.map((x) => [x.key, x.caption]), [
    [KEY, "Budget saves after refresh"],
    [`u/${CLIENT}/zzzz9999.mp4`, null],
    [`u/${CLIENT}/q1w2e3r4.mp4`, "caption with spaces"],
  ]);
  assert.equal(v[0].embedUrl, EMBED);
  assert.equal(v[0].watchUrl, WATCH);
  const many = Array.from({ length: 20 }, (_, i) => `Proof video: https://${SSS_HOST}/watch/u/${CLIENT}/vid${String(i).padStart(5, "0")}.mp4`).join("\n");
  assert.equal(parseProofVideos(many).length, MAX_PROOF_VIDEOS);
  assert.deepEqual(parseProofVideos(null), []);
  assert.deepEqual(parseProofVideos("nothing here"), []);
});

test("a Proof video line never leaks into the PROOF text", () => {
  const p = parseTaskDescription(`REQUEST #1 (R, 2026-12-12)\nPROOF: Done.\nProof video: ${WATCH}\n  indented stays out`);
  assert.equal(p.proof, "Done.");
});

function report(descr: string) {
  return buildReport({
    projectName: "P", goals: [], now: new Date("2026-12-16T12:00:00Z"),
    tasks: [{ name: "#1 Budget", completed: true, goal_id: null, parent_id: null, created_at: "2026-12-12T00:00:00Z", completed_at: "2026-12-14T00:00:00Z", description: descr }],
  });
}
const base = 'REQUEST #1 (R, 2026-12-12)\nClient wording: "x"\nPROOF: Cancel control added.';

test("no allowed link: no iframe or proof; the done writeup still opens the modal", () => {
  const html = renderReportHtml(report(`${base}\nProof video: https://evil.example/watch/${KEY}\nProof video: http://${SSS_HOST}/watch/${KEY}`));
  assert.doesNotMatch(html.replace(/<style>[\s\S]*?<\/style>/, ""), /<iframe|snap-shoot-share|see proof/);
  assert.match(html, /<a href="#done-task-1" aria-haspopup="dialog">What was done<\/a>/);
  assert.match(html, /id="done-task-1"/);
});

const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

test("the first proof video shows by default (no click-to-load); the modal has the title, subject and one description", () => {
  const html = renderReportHtml(report(`${base}\nProof video: ${WATCH} | Cancel flow`));
  assert.match(html, /<a href="#done-task-1" aria-haspopup="dialog">What was done<\/a> \(see proof\)/);
  const m = /<div class="modal" id="done-task-1" role="dialog" aria-modal="true" aria-labelledby="done-task-1-t">([\s\S]*?)<\/div><\/div><\/div><\/div>/.exec(html);
  assert.ok(m, "done modal present");
  assert.match(m![0], /<div class="panes"><div class="left">/);
  assert.doesNotMatch(html, /Load the proof|pvwait/);
  assert.equal((html.match(/<iframe /g) ?? []).length, 1);
  assert.match(m![0], /What was done<\/h2><p class="subj">[\s\S]*?<span>Budget<\/span>/);
  // the description appears exactly once (header), never again in the panes
  assert.equal((m![0].match(/Cancel control added\./g) ?? []).length, 1);
  assert.match(m![0], /<div class="head">[\s\S]*Cancel control added\.[\s\S]*<div class="panes">/);
});

test("selected video: one lazy, sandboxed, no-referrer iframe with the derived embed URL and an Open link", () => {
  const html = renderReportHtml(report(`${base}\nProof video: ${WATCH} | Cancel flow`), { proof: parseProofParam("task-1.0") });
  assert.equal((html.match(/<iframe /g) ?? []).length, 1);
  assert.match(html, new RegExp(`<iframe src="${esc(EMBED)}" title="[^"]*Cancel flow" loading="lazy" referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin" allow="fullscreen" allowfullscreen></iframe>`));
  assert.match(html, new RegExp(`<a class="open" href="${esc(WATCH)}" target="_blank" rel="noopener noreferrer">Open in Snap Shoot Share</a>`));
  assert.doesNotMatch(html, /<video|autoplay|class="pvr"/);
});

test("several videos: chooser is same-page links, only the chosen one is embedded; bad selections embed nothing", () => {
  const second = `https://${SSS_HOST}/watch/u/${CLIENT}/q1w2e3r4.mp4`;
  const d = `${base}\nProof video: ${WATCH} | <b>one</b>\nProof video: ${second} | "two" & more`;
  const html = renderReportHtml(report(d), { proof: parseProofParam("task-1.1") });
  assert.equal((html.match(/<iframe /g) ?? []).length, 1);
  assert.match(html, new RegExp(`<iframe src="${esc(`https://${SSS_HOST}/e/u/${CLIENT}/q1w2e3r4.mp4`)}"`));
  assert.match(html, /<a class="" href="\?done=1&amp;proof=task-1\.0">1\. &lt;b&gt;one&lt;\/b&gt;<\/a>/);
  assert.match(html, /<a class="on" href="\?done=1&amp;proof=task-1\.1" aria-current="true">2\. &quot;two&quot; &amp; more<\/a>/);
  assert.doesNotMatch(html, /<b>one<\/b>|<script/);
  // a bad selection falls back to the first video: still exactly one iframe, never the others
  for (const bad of ["task-1.5", "task-9.0", "task-1.-1", "../x.0", "task-1.0.0", "", null]) {
    const h = renderReportHtml(report(d), { proof: parseProofParam(bad as any) });
    assert.equal((h.match(/<iframe /g) ?? []).length, 1, String(bad));
    assert.match(h, new RegExp(`<iframe src="${esc(EMBED)}"`), String(bad));
  }
  assert.equal(parseProofParam("a".repeat(65) + ".0"), null);
  assert.deepEqual(parseProofParam("task-1.7"), { anchor: "task-1", index: 7 });
});

test("modals cross-link: email <-> what was done", () => {
  const T = "d9a6205a-18ea-4f02-be01-c8cda6ed6add";
  const r = buildReport({
    projectName: "P", now: new Date("2026-12-16T12:00:00Z"), scrub: false, goals: [],
    tasks: [{ name: "#1 Budget", completed: true, goal_id: null, parent_id: null, description: `${base.replace('"x"', '"budget numbers erased after refresh"')}\nSource email: x (Forge thread ${T})\nProof video: ${WATCH}` }],
    emailMessages: [{ id: "m", threadId: T, subject: "S", body: "- budget numbers erased after refresh", at: "2026-12-12T20:00:00Z", sender: "A" }],
  });
  const html = renderReportHtml(r);
  assert.match(html, /<a class="jump" href="\?done=1&amp;proof=task-1\.0(?:#dmk-task-1)?">See what was done<\/a>/);
  assert.match(html, /<a class="eopen" href="\?ask=1" aria-label="Open full email" title="Open full email"><svg/);
});

test("CSP: frame-src is exactly the Snap Shoot Share origin; nothing else loosened", () => {
  const csp = REPORT_HEADERS["Content-Security-Policy"];
  assert.match(csp, new RegExp(`frame-src ${SSS_ORIGIN.replace(/\./g, "\\.")}(;|$)`));
  assert.equal((csp.match(/frame-src/g) ?? []).length, 1);
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, new RegExp(`img-src ${SSS_ORIGIN.replace(/\./g, "\\.")} data:(;|$)`));
  assert.equal((csp.match(/img-src/g) ?? []).length, 1);
  assert.match(csp, /script-src 'none'/);
  assert.match(csp, /form-action 'self'/);
  assert.doesNotMatch(csp, /media-src|connect-src|\*|unsafe/);
});

test("embed origin reaches the page only inside rendered (authorized) HTML, never in headers other than CSP", () => {
  for (const [k, v] of Object.entries(REPORT_HEADERS)) if (k !== "Content-Security-Policy") assert.doesNotMatch(v, /snap-shoot-share/);
});

test("handler passes ?proof= to the renderer only for authorized pages (query cannot bypass access)", () => {
  const fs = require("node:fs") as typeof import("node:fs");
  const src = fs.readFileSync(`${process.cwd()}/lib/client-report/handlers.ts`, "utf8");
  // The proof selection is read after the access decision and the report load, inside the 200 path.
  const decision = src.indexOf("decideAccess(");
  const render = src.indexOf("renderReportHtml(report");
  assert.ok(decision > 0 && render > decision);
  assert.ok(src.indexOf("loadClientReport(") < render);
});
