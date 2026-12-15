import { createHash } from "crypto";
import { formatShortDay } from "./dates";
import type { ProofVideo } from "./proof";
import { findHighlights, type HighlightRange } from "./highlight";
import { STATUS_LABEL, type ClientReport, type ReportEmail, type ReportTask } from "./build";

/**
 * Server-only static HTML built as an escaped string (Next forbids
 * react-dom/server in route handlers). No script, no hydration, no inline
 * style attributes (the CSP only allows the one hashed stylesheet). Every
 * value goes through escapeHtml.
 */

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function formatReportDate(iso: string | null): string {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) : null;
  if (!m) return "";
  const month = MONTHS[Number(m[2]) - 1];
  if (!month) return "";
  return `${Number(m[3])} ${month} ${m[1]}`;
}

const URL_RE = /https:\/\/[^\s<>"')\]]+/gi;
// The owner's mailbox must never be linked or shown publicly.
const HIDDEN_DOMAINS = ["mail.google.com", "gmail.com", "googlemail.com"];

/** Lowercase, strip trailing dots (FQDN form), then suffix-match each domain. */
export function isHiddenHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  return HIDDEN_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

/** Splits text into plain strings and safe https links. Exported for tests. */
export function linkify(text: string): Array<string | { href: string; label: string }> {
  const parts: Array<string | { href: string; label: string }> = [];
  let last = 0;
  for (const match of text.matchAll(URL_RE)) {
    const start = match.index ?? 0;
    const raw = match[0].replace(/[.,;:!?]+$/, "");
    if (start > last) parts.push(text.slice(last, start));
    last = start + raw.length;
    let url: URL | null = null;
    try {
      url = new URL(raw);
    } catch {
      url = null;
    }
    // URL_RE only ever matches the https:// scheme, so no scheme check is needed.
    if (!url) {
      // Unparseable: drop it if it mentions a blocked domain at all.
      if (!HIDDEN_DOMAINS.some((d) => raw.toLowerCase().includes(d))) parts.push(raw);
    } else if (isHiddenHost(url.hostname)) {
      // Blocked mailbox host (with or without userinfo): dropped from the text.
    } else if (url.username || url.password) {
      parts.push(raw.replace(/\/\/[^/@]*@/, "//")); // never link, never echo credentials
    } else {
      parts.push({ href: url.toString(), label: raw });
    }
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

const ESC: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escapes text for both element content and quoted attributes. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ESC[c]);
}

/** Escaped text with safe https links; the only place a web <a> is ever emitted. */
function text(value: string): string {
  return linkify(value)
    .map((p) =>
      typeof p === "string"
        ? escapeHtml(p)
        : `<a href="${escapeHtml(p.href)}" rel="noopener noreferrer nofollow" target="_blank">${escapeHtml(p.label)}</a>`,
    )
    .join("");
}

/** Anchor ids are generated server-side; still validated before use in id/href. */
export function anchorId(value: string): string {
  return /^[a-z0-9-]{1,64}$/.test(value) ? value : "x";
}

/*
 * Tokens come from the app: app/globals.css `.dark` (background 240 10% 3.9%,
 * foreground 0 0% 98%, secondary/muted/border 240 3.7% 15.9%, muted-foreground
 * 240 5% 64.9%, --radius 0.5rem), the neutral-dark theme accent #e4e4e7, the
 * zinc-900 card surface, and the Inter font stack of app/layout.tsx. The app
 * default theme is neutral-dark, so this page is dark by default.
 */
export const REPORT_CSS = `
:root{color-scheme:dark;--background:#09090b;--foreground:#fafafa;--card:#18181b;--muted:#27272a;--border:#27272a;--muted-foreground:#a1a1aa;--accent:#e4e4e7;--radius:.5rem;--ask:#1e293b;--ask-edge:#60a5fa;--done:#14231a;--done-edge:#4ade80;--need:#2a1608;--need-edge:#fb923c}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:var(--background);color:var(--foreground);font:15px/1.55 Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif}
main{width:100%;min-width:0;overflow-wrap:anywhere;padding:1.5rem clamp(1rem,3vw,2.5rem) 1rem}
a{color:var(--accent);text-underline-offset:2px}
a:hover{text-decoration:none}
a:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:2px}
.brand{display:flex;align-items:center;gap:.6rem;color:var(--muted-foreground);font-size:.85rem;font-weight:600}
.brand svg{width:1.5rem;height:1.5rem}
h1,h2,h3,.meta,.summary,q{overflow-wrap:anywhere}
h1{font-size:clamp(1.5rem,3vw,2rem);line-height:1.2;margin:1rem 0 .25rem;letter-spacing:-.01em}
.meta{margin:0;color:var(--muted-foreground);font-size:.875rem}
.summary{margin:1.25rem 0 0;display:grid;gap:.5rem;max-width:40rem}
.summary strong{font-size:1.05rem}
progress{appearance:none;-webkit-appearance:none;width:100%;height:.6rem;border:0;border-radius:99px;overflow:hidden;background:var(--muted);color:var(--done-edge)}
progress::-webkit-progress-bar{background:var(--muted)}
progress::-webkit-progress-value{background:var(--done-edge);border-radius:99px}
progress::-moz-progress-bar{background:var(--done-edge);border-radius:99px}
h2{font-size:1.1rem;margin:2.25rem 0 .75rem;padding-bottom:.5rem;border-bottom:1px solid var(--border)}
ul{list-style:none;margin:0;padding:0}
.need{margin:1.75rem 0 0;padding:1rem 1.25rem;background:var(--need);border:1px solid var(--need-edge);border-left-width:6px;border-radius:var(--radius)}
.need h2{margin:0 0 .5rem;padding:0;border:0;color:var(--need-edge)}
.need li{padding:.4rem 0;white-space:pre-line;overflow-wrap:anywhere}
.task{display:grid;grid-template-columns:minmax(0,1fr);gap:.75rem;padding:1rem;margin:0 0 .6rem;background:var(--card);border:1px solid var(--border);border-radius:var(--radius);scroll-margin-top:1rem}
.task:target,.email:target{outline:2px solid var(--accent)}
.cell{min-width:0;overflow-wrap:anywhere;white-space:pre-line}
.lab{display:block;margin:0 0 .25rem;font-size:.7rem;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--muted-foreground);white-space:normal}
.lab a{color:inherit}
h3{font-size:1rem;line-height:1.35;margin:0;white-space:normal}
h3 a{color:var(--foreground);text-decoration:none}
h3 a:hover{text-decoration:underline}
.num{color:var(--muted-foreground);font-weight:600}
.pill{display:inline-flex;align-items:center;gap:.35rem;padding:.15rem .6rem;border-radius:99px;font-size:.78rem;font-weight:600;border:1px solid var(--border);background:var(--muted);color:var(--muted-foreground);white-space:nowrap}
.pill::before{content:"";width:.5rem;height:.5rem;border-radius:50%;background:currentColor}
.s-done .pill{background:#052e16;border-color:#166534;color:#4ade80}
.s-in_progress .pill{background:#2e2106;border-color:#854d0e;color:#fbbf24}
.s-waiting .pill{background:#2e1306;border-color:#9a3412;color:#fb923c}
.task progress{height:.35rem;margin-top:.5rem;color:#fbbf24}
.s-in_progress progress::-webkit-progress-value{background:#fbbf24}
.s-in_progress progress::-moz-progress-bar{background:#fbbf24}
.s-waiting progress::-webkit-progress-value{background:#fb923c}
.s-waiting progress::-moz-progress-bar{background:#fb923c}
.asked,.did,.blk{padding:.6rem .8rem;border-radius:var(--radius);border-left:4px solid}
.asked{background:var(--ask);border-color:var(--ask-edge)}
.asked q{quotes:"\\201C" "\\201D";font-style:italic}
.did{background:var(--done);border-color:var(--done-edge)}
.blk{background:var(--need);border-color:var(--need-edge)}
.empty{color:var(--muted-foreground)}
.spacer{display:none}
.dates{margin:0;display:grid;gap:.35rem}
.dates div{display:flex;justify-content:space-between;gap:.75rem;font-size:.85rem}
.dates dt{margin:0;color:var(--muted-foreground);font-size:.8rem}
.dates dd{margin:0;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.emails h2{margin-top:3rem}
.email{margin:0 0 1rem;padding:1rem 1.25rem;background:var(--card);border:1px solid var(--border);border-radius:var(--radius);scroll-margin-top:1rem}
.email h3{margin-bottom:.15rem}
.email .body{margin:.75rem 0;padding:.75rem 1rem;background:var(--ask);border-left:4px solid var(--ask-edge);border-radius:var(--radius);white-space:pre-wrap;overflow-wrap:anywhere}
.email .back{margin:.5rem 0 0;font-size:.85rem;color:var(--muted-foreground);min-width:0}
.backlist{display:flex;flex-wrap:wrap;gap:.25rem .75rem;margin:.25rem 0 0;padding:0;min-width:0}
.backlist li{min-width:0;max-width:100%;overflow-wrap:anywhere}
a:focus-visible,button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
.modal{display:none;position:fixed;inset:0;z-index:50;align-items:center;justify-content:center;padding:1rem}
.modal:target{display:flex}
.modal:has(:target){display:flex}
body:has(.modal:target){overflow:hidden}
body:has(.modal :target){overflow:hidden}
.modal .backdrop{position:absolute;inset:0;background:rgba(0,0,0,.72)}
.modal .sheet{position:relative;display:flex;flex-direction:column;width:100%;max-width:44rem;max-height:calc(100vh - 2rem);max-height:calc(100dvh - 2rem);background:var(--card);border:1px solid var(--border);border-radius:var(--radius);box-shadow:0 20px 60px rgba(0,0,0,.6)}
.modal .head{display:flex;gap:1rem;justify-content:space-between;align-items:flex-start;padding:1rem 1.25rem;border-bottom:1px solid var(--border)}
.modal .head h2{margin:0;padding:0;border:0;font-size:1.05rem;min-width:0}
.modal .head .meta{margin:.2rem 0 0}
.modal .close{flex:none;padding:.3rem .8rem;border:1px solid var(--border);border-radius:var(--radius);background:var(--muted);color:var(--foreground);text-decoration:none;font-size:.85rem}
.modal .mbody{margin:0;padding:1rem 1.25rem;overflow:auto;overscroll-behavior:contain;overflow-wrap:anywhere;min-height:0}
.msec{white-space:pre-wrap}
.att{margin:1.5rem 0 .5rem;padding:.4rem 0 0;border:0;border-top:1px solid var(--border);font-size:.9rem;color:var(--muted-foreground)}
.listed{margin:1.25rem 0 0;font-size:.85rem;color:var(--muted-foreground)}
mark{background:rgba(59,130,246,.32);color:var(--foreground);box-shadow:0 0 0 2px var(--ask-edge);border-radius:3px;scroll-margin-top:4rem}
.jump{display:inline-block;margin:.4rem 0 0;font-size:.85rem}
.gate{max-width:26rem;margin:15vh auto 0;padding:1.5rem;background:var(--card);border:1px solid var(--border);border-radius:var(--radius)}
.gate h1{font-size:1.2rem;margin:.75rem 0 .5rem}
.gate label{display:block;margin:1rem 0 .35rem;font-size:.85rem;color:var(--muted-foreground)}
.gate input[type=password]{box-sizing:border-box;width:100%;padding:.6rem .75rem;background:var(--background);color:var(--foreground);border:1px solid var(--border);border-radius:var(--radius);font:inherit}
.gate button{margin-top:1rem;width:100%;padding:.6rem .75rem;background:var(--accent);color:#09090b;border:0;border-radius:var(--radius);font:inherit;font-weight:600;cursor:pointer}
.gate .err{margin:.75rem 0 0;padding:.5rem .75rem;border:1px solid var(--need-edge);background:var(--need);border-radius:var(--radius);font-size:.85rem}
.modal .sheet.wide{max-width:72rem}
.panes{display:grid;grid-template-columns:minmax(0,1fr);overflow:auto;min-height:0;overscroll-behavior:contain}
.panes>div{min-width:0;padding:1rem 1.25rem}
.panes .right{border-top:1px solid var(--border);background:var(--background)}
.dpill{display:flex;flex-wrap:wrap;align-items:center;gap:.6rem;margin:0 0 .9rem}
.dtext{margin:.25rem 0 1rem}
.xlink{display:inline-block;margin:.5rem 0 0;font-size:.85rem}
.chips{display:flex;flex-wrap:wrap;gap:.4rem;margin:0 0 .75rem}
.chips a{padding:.25rem .7rem;border:1px solid var(--border);border-radius:99px;background:var(--muted);color:var(--muted-foreground);font-size:.8rem;text-decoration:none;max-width:100%;overflow-wrap:anywhere}
.chips a.on{background:var(--ask);border-color:var(--ask-edge);color:var(--foreground)}
.pvwait{display:flex;align-items:center;justify-content:center;aspect-ratio:16/9;border:1px dashed var(--border);border-radius:var(--radius);color:var(--muted-foreground)}
.pvp iframe{display:block;width:100%;aspect-ratio:16/9;border:0;border-radius:var(--radius);background:#000}
.pvp .cap{margin:.5rem 0 0;font-size:.85rem;color:var(--muted-foreground);overflow-wrap:anywhere}
.pvp .open{display:inline-block;margin:.35rem 0 0;font-size:.85rem}
@media (min-width:48rem){
.modal .sheet.wide{height:calc(100dvh - 2rem)}
.panes{grid-template-columns:minmax(0,1fr) minmax(0,1.5fr);overflow:hidden;flex:1}
.panes>div{overflow:auto;overscroll-behavior:contain}
.panes .right{border-top:0;border-left:1px solid var(--border)}
}
footer{padding:1.5rem clamp(1rem,3vw,2.5rem) 2.5rem;color:var(--muted-foreground);font-size:.8rem}
@media (max-width:40rem){
.modal{padding:.5rem}
.modal .sheet{max-height:calc(100dvh - 1rem)}
}
@media (min-width:64rem){
.has-need .spacer{display:block}
.task{grid-template-columns:minmax(12rem,1.1fr) 9.5rem minmax(0,1.5fr) minmax(0,1.5fr) 11.5rem;align-items:start;gap:1rem}
.has-need .task{grid-template-columns:minmax(12rem,1.1fr) 9.5rem minmax(0,1.4fr) minmax(0,1.4fr) 11.5rem minmax(0,1fr)}
.task>.cell.pillcell{padding-top:.1rem}
}
@media print{
:root{color-scheme:light;--background:#fff;--foreground:#111;--card:#fff;--muted:#e4e4e7;--border:#d4d4d8;--muted-foreground:#52525b;--accent:#111;--ask:#eff6ff;--ask-edge:#2563eb;--done:#f0fdf4;--done-edge:#16a34a;--need:#fff7ed;--need-edge:#c2410c}
body{background:#fff}
.task,.email,.need{break-inside:avoid}
.modal{display:none!important}
.pvp iframe{display:none}
a{color:#111}
}
`;

/** CSP style hash for the inline stylesheet, so style-src needs no 'unsafe-inline'. */
export const REPORT_CSS_HASH = `sha256-${createHash("sha256").update(REPORT_CSS, "utf8").digest("base64")}`;

const LOGO_SVG =
  '<svg viewBox="0 0 128 128" aria-hidden="true" focusable="false"><rect width="128" height="128" rx="28" fill="#15171c"/><g stroke="#c084fc" stroke-width="6.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M30 58h32l13-10h15v10h7"/><path d="M36 58v9h52v-9"/><path d="M52 67v9h24v-9"/><path d="M54 76h20l5 12H49z"/></g></svg>';

function splitNumber(title: string): { num: string; rest: string } {
  const m = /^(#\d+)\s*(.*)$/.exec(title);
  return m ? { num: m[1], rest: m[2] } : { num: "", rest: title };
}

function modalId(task: ReportTask): string {
  return `ask-${anchorId(task.anchor)}`;
}

function sectionHtml(text: string, ranges: HighlightRange[], idFor: (n: number) => string): string {
  if (ranges.length === 0) return escapeHtml(text);
  let out = "";
  let pos = 0;
  for (const r of ranges) {
    if (r.start < pos) continue;
    out += escapeHtml(text.slice(pos, r.start));
    out += `<mark id="${idFor(0)}">${escapeHtml(text.slice(r.start, r.end))}</mark>`;
    pos = r.end;
  }
  return out + escapeHtml(text.slice(pos));
}

/** The message body, each attachment's text, and filename-only attachments. Marks only when ranges are given. */
function emailContentHtml(email: ReportEmail, ranges: HighlightRange[], markId: (n: number) => string): string {
  let n = 0;
  const parts = email.sections.map((sec, i) => {
    const mine = ranges.filter((r) => r.section === i);
    const html = sectionHtml(sec.text, mine, () => markId(n++));
    const head = sec.heading !== null ? `<h3 class="att">${escapeHtml(sec.heading)}</h3>` : "";
    return `${head}<div class="msec">${html}</div>`;
  });
  if (email.listedAttachments.length > 0) {
    parts.push(`<p class="listed">Also attached (not shown): ${email.listedAttachments.map(escapeHtml).join(", ")}</p>`);
  }
  return parts.join("");
}

function highlightsFor(task: ReportTask, email: ReportEmail): HighlightRange[] {
  return findHighlights(email.sections, task.clientWording);
}

function markIdFor(task: ReportTask): (n: number) => string {
  const base = `mk-${anchorId(task.anchor)}`;
  return (n) => (n === 0 ? base : `${base}-${n + 1}`);
}

function renderModal(task: ReportTask, email: ReportEmail, doneLink: boolean): string {
  const id = modalId(task);
  const back = `#${anchorId(task.anchor)}`;
  const date = formatReportDate(email.date);
  const ranges = highlightsFor(task, email);
  const markId = markIdFor(task);
  return (
    `<div class="modal" id="${id}" role="dialog" aria-modal="true" aria-labelledby="${id}-t">` +
    `<a class="backdrop" href="${back}" tabindex="-1" aria-hidden="true"></a>` +
    `<div class="sheet"><div class="head"><div><h2 id="${id}-t">${escapeHtml(email.subject)}</h2>` +
    `<p class="meta">${escapeHtml(email.sender)}${date ? ` &middot; ${escapeHtml(date)}` : ""}</p>` +
    (ranges.length > 0 ? `<a class="jump" href="#${markId(0)}">Jump to your request</a>` : "") +
    (doneLink ? ` <a class="jump" href="#${doneModalId(task)}">See what was done</a>` : "") +
    `</div><a class="close" href="${back}">Close</a></div>` +
    `<div class="mbody">${emailContentHtml(email, ranges, markId)}</div></div></div>`
  );
}

function hasMark(task: ReportTask, email: ReportEmail | undefined): boolean {
  return !!email && highlightsFor(task, email).length > 0;
}

/** Total bytes of duplicated email text allowed in modals before falling back to links. */
const MAX_MODAL_BYTES = 1_500_000;

function doneModalId(task: ReportTask): string {
  return `done-${anchorId(task.anchor)}`;
}

function datesDl(task: ReportTask): string {
  const day = (iso: string | null) => formatShortDay(iso) || "&mdash;";
  return (
    `<dl class="dates">` +
    `<div><dt>Requested</dt><dd>${day(task.requestedOn)}</dd></div>` +
    `<div><dt>Task created</dt><dd>${day(task.createdOn)}</dd></div>` +
    `<div><dt>Completed</dt><dd>${day(task.completedOn)}</dd></div></dl>`
  );
}

/** Which proof video the page was opened with: ?proof=<task anchor>.<index>. */
export interface ProofSelection {
  anchor: string;
  index: number;
}

export function parseProofParam(value: string | null | undefined): ProofSelection | null {
  const m = /^([a-z0-9-]{1,64})\.([0-7])$/.exec(value ?? "");
  return m ? { anchor: m[1], index: Number(m[2]) } : null;
}

function proofHref(task: ReportTask, i: number): string {
  const a = anchorId(task.anchor);
  return `?proof=${a}.${i}#${doneModalId(task)}`;
}

function videoPane(task: ReportTask, v: ProofVideo, i: number): string {
  const a = anchorId(task.anchor);
  const label = v.caption ?? `Proof video ${i + 1}`;
  return (
    `<div class="pvp">` +
    `<iframe src="${escapeHtml(v.embedUrl)}" title="${escapeHtml(`Proof video for ${a}: ${label}`)}" loading="lazy" ` +
    `referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin" allow="fullscreen" allowfullscreen></iframe>` +
    (v.caption ? `<p class="cap">${escapeHtml(v.caption)}</p>` : "") +
    `<a class="open" href="${escapeHtml(v.watchUrl)}" target="_blank" rel="noopener noreferrer">Open in Snap Shoot Share</a></div>`
  );
}

/**
 * Two panes: what was done (text, status, dates) and the proof videos. No
 * script. Only the ONE selected video of the ONE selected request is ever
 * emitted as an iframe (?proof=<anchor>.<n>, a link back to this same page),
 * because browsers still fetch lazy iframes inside display:none containers, and
 * 20 requests must not start 40 player loads.
 */
function renderDoneModal(task: ReportTask, emailLink: string | null, sel: ProofSelection | null): string {
  const id = doneModalId(task);
  const a = anchorId(task.anchor);
  const back = `#${a}`;
  const videos = task.videos;
  const showBar = task.percent !== null && (task.status === "in_progress" || task.status === "waiting");
  const chosen = sel && sel.anchor === a && sel.index < videos.length ? sel.index : null;
  const chooser =
    videos.length > 1
      ? `<div class="chips">${videos.map((v, i) => `<a class="${i === chosen ? "on" : ""}" href="${proofHref(task, i)}"${i === chosen ? ' aria-current="true"' : ""}>${i + 1}. ${escapeHtml(v.caption ?? `Video ${i + 1}`)}</a>`).join("")}</div>`
      : "";
  const player =
    chosen !== null
      ? videoPane(task, videos[chosen], chosen)
      : `<div class="pvwait"><a href="${proofHref(task, 0)}">Load the proof video</a></div>`;
  return (
    `<div class="modal" id="${id}" role="dialog" aria-modal="true" aria-labelledby="${id}-t">` +
    `<a class="backdrop" href="${back}" tabindex="-1" aria-hidden="true"></a>` +
    `<div class="sheet wide"><div class="head"><div><h2 id="${id}-t">${escapeHtml(task.title)}</h2>` +
    `<p class="meta">What was done and the proof</p></div><a class="close" href="${back}">Close</a></div>` +
    `<div class="panes"><div class="left">` +
    `<div class="dpill"><span class="pill s-${task.status}">${escapeHtml(STATUS_LABEL[task.status])}${showBar ? ` ${task.percent}%` : ""}</span></div>` +
    (showBar ? `<progress max="100" value="${task.percent}" aria-label="Progress ${task.percent}%"></progress>` : "") +
    `<div class="dtext">${task.proof ? `<div class="did">${text(task.proof)}</div>` : `<div class="empty">Not yet</div>`}</div>` +
    datesDl(task) +
    (emailLink ? `<a class="xlink" href="${emailLink}">See what you asked (original email)</a>` : "") +
    `</div><div class="right">${chooser}${player}</div>` +
    `</div></div></div>`
  );
}

interface ItemOpts {
  /** A per-request email modal exists. */
  emailModal: boolean;
  /** The email modal has a highlighted passage. */
  marked: boolean;
  needCol: boolean;
  /** A "what was done" modal with proof videos exists. */
  doneModal: boolean;
}

function item(task: ReportTask, o: ItemOpts): string {
  const modal = o.emailModal, marked = o.marked, needCol = o.needCol;
  const a = anchorId(task.anchor);
  const { num, rest } = splitNumber(task.title);
  const showBar = task.percent !== null && (task.status === "in_progress" || task.status === "waiting");

  // With a modal the link opens the whole email in place (CSS :target, no script);
  // otherwise it jumps to the "Source emails" section at the bottom.
  const askedLabel = task.emailAnchor
    ? modal
      ? `<a href="#${marked ? markIdFor(task)(0) : modalId(task)}" aria-haspopup="dialog">What you asked</a> (open email)`
      : `<a href="#${anchorId(task.emailAnchor)}">What you asked</a> (see email)`
    : "What you asked";
  const askedCell = task.clientWording
    ? `<div class="cell"><span class="lab">${askedLabel}</span><div class="asked"><q>${text(task.clientWording)}</q></div></div>`
    : `<div class="cell"><span class="lab">What you asked</span><div class="empty">&mdash;</div></div>`;
  // With proof videos "What was done" opens the two-pane modal; without, it is a plain self link.
  const doneLabel = o.doneModal
    ? `<a href="${proofHref(task, 0)}" aria-haspopup="dialog">What was done</a> (watch proof)`
    : `<a href="#${a}">What was done</a>`;
  const didCell = task.proof
    ? `<div class="cell"><span class="lab">${doneLabel}</span><div class="did">${text(task.proof)}</div></div>`
    : o.doneModal
      ? `<div class="cell"><span class="lab">${doneLabel}</span><div class="empty">Not yet</div></div>`
      : `<div class="cell"><span class="lab">What was done</span><div class="empty">Not yet</div></div>`;
  const datesCell = `<div class="cell"><span class="lab">Dates</span>${datesDl(task)}</div>`;
  // The "Needs your answer" cell exists only when there is something to answer,
  // so rows never carry a blank column.
  // The cell is always emitted so every row shares one column grid; when there
  // is nothing to answer it is an empty, hidden-from-AT spacer (display:none on mobile).
  const blkCell = task.blocker
    ? `<div class="cell"><span class="lab">Needs your answer</span><div class="blk">${text(task.blocker)}</div></div>`
    : needCol
      ? `<div class="cell spacer" aria-hidden="true"></div>`
      : "";

  return (
    `<li class="task s-${task.status}" id="${a}">` +
    `<div class="cell"><h3><a href="#${a}">${num ? `<span class="num">${escapeHtml(num)}</span> ` : ""}${escapeHtml(rest)}</a></h3></div>` +
    `<div class="cell pillcell"><span class="pill">${escapeHtml(STATUS_LABEL[task.status])}${showBar ? ` ${task.percent}%` : ""}</span>` +
    `${showBar ? `<progress max="100" value="${task.percent}" aria-label="Progress ${task.percent}%"></progress>` : ""}</div>` +
    `${askedCell}${didCell}${datesCell}${blkCell}</li>`
  );
}

export function renderReportHtml(report: ClientReport, opts: { proof?: ProofSelection | null } = {}): string {
  const generated = formatShortDay(report.generatedOn);
  const ask =
    report.needsAnswer.length > 0
      ? `<section class="need" aria-labelledby="needs-answer"><h2 id="needs-answer">Needs your answer</h2><ul>` +
        report.needsAnswer
          .map(
            (t) =>
              `<li><strong><a href="#${anchorId(t.anchor)}">${escapeHtml(t.title)}</a></strong><br>${text(t.blocker ?? "")}</li>`,
          )
          .join("") +
        `</ul></section>`
      : "";
  // One modal per request that links an email, until the duplicated-text budget
  // is spent; later requests link to the "Source emails" section instead.
  const emailByAnchor = new Map(report.emails.map((e) => [e.anchor, e]));
  const modals: string[] = [];
  // The sixth ("Needs your answer") column exists only when some request has a blocker.
  const needCol = report.needsAnswer.length > 0;
  const withModal = new Set<string>();
  const markedTasks = new Set<string>();
  let modalBytes = 0;
  for (const g of report.groups) {
    for (const t of g.tasks) {
      const e = t.emailAnchor ? emailByAnchor.get(t.emailAnchor) : undefined;
      if (!e) continue;
      const html = renderModal(t, e, t.videos.length > 0);
      if (modalBytes + html.length > MAX_MODAL_BYTES) continue;
      modalBytes += html.length;
      modals.push(html);
      withModal.add(t.anchor);
      if (hasMark(t, e)) markedTasks.add(t.anchor);
    }
  }
  // "What was done" modals: one per request that has proof videos (small: the iframe src is a short URL).
  const doneModals: string[] = [];
  for (const g of report.groups) {
    for (const t of g.tasks) {
      if (t.videos.length === 0) continue;
      const emailLink = withModal.has(t.anchor) ? `#${markedTasks.has(t.anchor) ? markIdFor(t)(0) : modalId(t)}` : null;
      doneModals.push(renderDoneModal(t, emailLink, opts.proof ?? null));
    }
  }
  const groups = report.groups
    .map(
      (g, gi) =>
        `<section aria-labelledby="g${gi}"><h2 id="g${gi}">${escapeHtml(g.goalName)}</h2><ul>${g.tasks
          .map((t) => item(t, { emailModal: withModal.has(t.anchor), marked: markedTasks.has(t.anchor), needCol, doneModal: t.videos.length > 0 }))
          .join("")}</ul></section>`,
    )
    .join("");
  const emails =
    report.emails.length > 0
      ? `<section class="emails" aria-labelledby="source-emails"><h2 id="source-emails">Source emails</h2>` +
        report.emails
          .map((e) => {
            const date = formatReportDate(e.date);
            return (
              `<article class="email" id="${anchorId(e.anchor)}"><h3>${escapeHtml(e.subject)}</h3>` +
              `<p class="meta">${escapeHtml(e.sender)}${date ? ` &middot; ${escapeHtml(date)}` : ""}</p>` +
              `<div class="body">${emailContentHtml(e, [], () => "")}</div>` +
              `<div class="back">Requests from this email:<ul class="backlist">${e.tasks
                .map((t) => `<li><a href="#${anchorId(t.anchor)}">${escapeHtml(t.title)}</a></li>`)
                .join("")}</ul></div></article>`
            );
          })
          .join("") +
        `</section>`
      : "";
  // email_off stops Cloudflare rewriting anything address-like to "[email
  // protected]" (and injecting its decode script). Addresses are already
  // scrubbed from every email body, so there is nothing for it to rewrite.
  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="dark light">` +
    `<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer">` +
    `<title>${escapeHtml(`${report.projectName} - report`)}</title><style>${REPORT_CSS}</style></head>` +
    `<body><!--email_off--><main${needCol ? ' class="has-need"' : ""}><header><div class="brand">${LOGO_SVG}<span>Focus: Forge</span></div>` +
    `<h1>${escapeHtml(report.projectName)}</h1>` +
    `<p class="meta">Report generated ${escapeHtml(generated)}</p>` +
    `<div class="summary"><strong>${report.done} of ${report.total} complete</strong>` +
    `<progress max="${Math.max(report.total, 1)}" value="${report.done}" aria-label="${report.done} of ${report.total} complete"></progress></div></header>` +
    `${ask}${groups}${report.groups.length === 0 ? "<p>Nothing to report yet.</p>" : ""}${emails}${modals.join("")}${doneModals.join("")}</main><!--/email_off-->` +
    `<footer>The Portland Company</footer></body></html>`
  );
}


/**
 * The passcode form page. Generic on purpose: it names nothing about the
 * project and renders identically for a wrong passcode, a locked link and an
 * unknown or revoked link, so it reveals nothing about the link.
 */
export function renderPasscodeHtml(opts: { action: string; formToken: string; failed: boolean }): string {
  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="dark light">` +
    `<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer">` +
    `<title>Enter passcode</title><style>${REPORT_CSS}</style></head>` +
    `<body><main><div class="gate"><div class="brand">${LOGO_SVG}<span>Focus: Forge</span></div>` +
    `<h1>This report is protected</h1><p class="meta">Enter the passcode you were given.</p>` +
    (opts.failed
      ? `<p class="err" role="alert">That passcode did not work, or there were too many attempts. Wait a few minutes and try again.</p>`
      : "") +
    `<form method="post" action="${escapeHtml(opts.action)}" autocomplete="off">` +
    `<input type="hidden" name="ft" value="${escapeHtml(opts.formToken)}">` +
    `<label for="pc">Passcode</label>` +
    `<input id="pc" name="passcode" type="password" required maxlength="200" autocomplete="off" autofocus>` +
    `<button type="submit">Open report</button></form></div></main></body></html>`
  );
}
