import { createHash } from "crypto";
import { splitCause } from "./parse";
import { formatShortDay, formatLaDateTime, formatPrettyDay, formatPrettyWhen, shortTaskId } from "./dates";
import { MAX_PROOF_ITEMS, type ProofExtra, type ProofSource, type ProofVideo } from "./proof";
import { findHighlights, type HighlightRange } from "./highlight";
import { STATUS_LABEL, type ApprovalSide, type ClientReport, type ReportApprovals, type ReportEmail, type ReportTask } from "./build";

/**
 * Server-only static HTML built as an escaped string (Next forbids
 * react-dom/server in route handlers). No script, no hydration, no inline
 * style attributes (the CSP only allows the one hashed stylesheet). Every
 * value goes through escapeHtml.
 */

/** An ISO day (or a string starting with one) in the report style, "Jan. 1st, 2026"; "" when unusable. */
export function formatReportDate(iso: string | null): string {
  const m = iso ? /^(\d{4}-\d{2}-\d{2})/.exec(iso) : null;
  return m ? formatPrettyDay(m[1]) : "";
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
const DARK_TOKENS =
  "color-scheme:dark;--background:#09090b;--foreground:#fafafa;--card:#18181b;--muted:#27272a;--border:#27272a;--muted-foreground:#a1a1aa;--accent:#e4e4e7;--ask:#1e293b;--ask-edge:#60a5fa;--done:#14231a;--done-edge:#4ade80;--need:#2a1608;--need-edge:#fb923c;--elink:#8ab4f8;--emark:rgba(250,204,21,.3);--mark:rgba(59,130,246,.32);--sh-sm:rgba(0,0,0,.35);--sh-lg:rgba(0,0,0,.6);--sh-tip:rgba(0,0,0,.45);--p-done-bg:#052e16;--p-done-bd:#166534;--p-done-fg:#4ade80;--p-prog-bg:#2e2106;--p-prog-bd:#854d0e;--p-prog-fg:#fbbf24;--p-wait-bg:#2e1306;--p-wait-bd:#9a3412;--p-wait-fg:#fb923c;--bar-prog:#fbbf24;--bar-wait:#fb923c";
// Light set: every text/background pair is at least 4.5:1 (WCAG AA); the print rules reuse it.
const LIGHT_TOKENS =
  "color-scheme:light;--background:#fafafa;--foreground:#111;--card:#fff;--muted:#e4e4e7;--border:#d4d4d8;--muted-foreground:#52525b;--accent:#111;--ask:#eff6ff;--ask-edge:#2563eb;--done:#f0fdf4;--done-edge:#15803d;--need:#fff7ed;--need-edge:#c2410c;--elink:#1a56c4;--emark:#fde68a;--mark:rgba(59,130,246,.22);--sh-sm:rgba(0,0,0,.12);--sh-lg:rgba(0,0,0,.28);--sh-tip:rgba(0,0,0,.2);--p-done-bg:#dcfce7;--p-done-bd:#86efac;--p-done-fg:#166534;--p-prog-bg:#fef3c7;--p-prog-bd:#fcd34d;--p-prog-fg:#92400e;--p-wait-bg:#ffedd5;--p-wait-bd:#fdba74;--p-wait-fg:#9a3412;--bar-prog:#d97706;--bar-wait:#ea580c";

/**
 * The viewer's Forge profile preference (profiles.theme_preset) when it pins a
 * mode, emitted as <html data-theme>. Anything else (system, null, legacy or
 * unknown presets, anonymous viewer) leaves the OS setting in charge.
 */
export type ReportTheme = "light" | "dark";
export function reportThemeFromPreset(preset: string | null | undefined): ReportTheme | null {
  if (preset === "light" || preset === "neutral-light" || preset === "liquid-glass-light") return "light";
  if (preset === "dark" || preset === "neutral-dark" || preset === "liquid-glass-dark") return "dark";
  return null;
}

export const REPORT_CSS = `
:root{--radius:.5rem;${DARK_TOKENS}}
@media (prefers-color-scheme:dark){:root{${DARK_TOKENS}}}
@media (prefers-color-scheme:light){:root{${LIGHT_TOKENS}}}
html[data-theme=dark]{${DARK_TOKENS}}
html[data-theme=light]{${LIGHT_TOKENS}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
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
.idb{display:inline-block;padding:.05rem .5rem;border-radius:99px;border:1px solid var(--border);background:var(--muted);color:var(--muted-foreground);font-size:.75rem;font-weight:600;letter-spacing:.03em;font-variant-numeric:tabular-nums;white-space:nowrap;vertical-align:middle}
.pill{display:inline-flex;align-items:center;gap:.35rem;padding:.15rem .6rem;border-radius:99px;font-size:.78rem;font-weight:600;border:1px solid var(--border);background:var(--muted);color:var(--muted-foreground);white-space:nowrap}
.pill::before{content:"";width:.5rem;height:.5rem;border-radius:50%;background:currentColor}
.pill.s-done{background:var(--p-done-bg);border-color:var(--p-done-bd);color:var(--p-done-fg)}
.pill.s-in_progress{background:var(--p-prog-bg);border-color:var(--p-prog-bd);color:var(--p-prog-fg)}
.pill.s-waiting{background:var(--p-wait-bg);border-color:var(--p-wait-bd);color:var(--p-wait-fg)}
.task progress{height:.35rem;margin-top:.5rem;color:var(--bar-prog)}
.s-in_progress progress::-webkit-progress-value{background:var(--bar-prog)}
.s-in_progress progress::-moz-progress-bar{background:var(--bar-prog)}
.s-waiting progress::-webkit-progress-value{background:var(--bar-wait)}
.s-waiting progress::-moz-progress-bar{background:var(--bar-wait)}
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
.modal .dates.hrow{display:flex;flex-wrap:wrap;gap:.35rem 1.5rem;margin:.6rem 0 0}
.modal .dates.hrow div{display:block}
.modal .dates.hrow dt{display:block;font-size:.7rem;font-weight:700;text-transform:uppercase;letter-spacing:.06em}
.modal .dates.hrow dd{text-align:left;white-space:normal;font-size:.85rem}
.modal .dates.hrow .pill{white-space:normal}
.modal .head .subj{margin:.25rem 0 0;font-size:1.05rem;font-weight:600;line-height:1.35;overflow-wrap:anywhere}
.modal .head .bline{margin:.4rem 0 0}
.modal .head .did{margin:.5rem 0 0;font-size:.9rem;white-space:pre-wrap;overflow-wrap:anywhere}
.modal .head .dpill{margin:.6rem 0 0}
.emails h2{margin-top:3rem}
.email{margin:0 0 1rem;padding:1rem 1.25rem;background:var(--card);border:1px solid var(--border);border-radius:var(--radius);scroll-margin-top:1rem}
.email h3{margin-bottom:.15rem}
.email .body{margin:.75rem 0;padding:.75rem 1rem;background:var(--ask);border-left:4px solid var(--ask-edge);border-radius:var(--radius);white-space:pre-wrap;overflow-wrap:anywhere}
.email .back{margin:.5rem 0 0;font-size:.85rem;color:var(--muted-foreground);min-width:0}
.backlist{display:flex;flex-wrap:wrap;gap:.25rem .75rem;margin:.25rem 0 0;padding:0;min-width:0}
.backlist li{min-width:0;max-width:100%;overflow-wrap:anywhere}
a:focus-visible,button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
.modal{display:none;position:fixed;inset:0;z-index:50;align-items:center;justify-content:center;padding:1rem}
.modal:target,.modal.is-open{display:flex}
.modal:has(:target){display:flex}
body:has(.modal:target),body:has(.modal.is-open){overflow:hidden}
body:has(.modal :target){overflow:hidden}
body:has(:target) .modal.is-open:not(:target):not(:has(:target)){display:none}
body:has(.task:target,.email:target):has(.modal.is-open){overflow:auto}
.modal .backdrop{position:absolute;inset:0;background:rgba(0,0,0,.72)}
.modal .sheet{position:relative;display:flex;flex-direction:column;width:100%;max-width:44rem;max-height:calc(100vh - 2rem);max-height:calc(100dvh - 2rem);background:var(--card);border:1px solid var(--border);border-radius:var(--radius);box-shadow:0 20px 60px var(--sh-lg)}
.modal .head{display:flex;gap:1rem;justify-content:space-between;align-items:flex-start;padding:1rem 1.25rem;border-bottom:1px solid var(--border)}
.modal .head h2{margin:0;padding:0;border:0;font-size:1.05rem;min-width:0}
.modal .head .meta{margin:.2rem 0 0}
.modal .close.x{display:inline-flex;align-items:center;justify-content:center;width:2rem;height:2rem;padding:0;line-height:1}
.modal .close.x svg{width:1.1rem;height:1.1rem}
.modal .close.x:hover{border-color:var(--accent)}
.modal .close{flex:none;padding:.3rem .8rem;border:1px solid var(--border);border-radius:var(--radius);background:var(--muted);color:var(--foreground);text-decoration:none;font-size:.85rem}
.modal .mbody{margin:0;padding:1rem 1.25rem;overflow:auto;overscroll-behavior:contain;overflow-wrap:anywhere;min-height:0}
.msec{white-space:pre-wrap}
.att{margin:1.5rem 0 .5rem;padding:.4rem 0 0;border:0;border-top:1px solid var(--border);font-size:.9rem;color:var(--muted-foreground)}
.listed{margin:1.25rem 0 0;font-size:.85rem;color:var(--muted-foreground)}
mark{background:var(--mark);color:var(--foreground);box-shadow:0 0 0 2px var(--ask-edge);border-radius:3px;scroll-margin-top:4rem}
.jump,.lti{display:inline-block;margin:.4rem .6rem 0 0;font-size:.85rem}
.modal .sheet.wide{width:min(100%,72rem);max-width:100%;min-width:min(100%,22rem);height:auto;min-height:min(100%,8rem);resize:both;overflow:auto}
.modal .head h2.dh{display:flex;align-items:center;gap:.5rem}
.modal .head h2.dh svg{width:1.25rem;height:1.25rem;flex:none;color:var(--muted-foreground)}
.modal .head .hmain{min-width:0;flex:1}
.modal .head .subj{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;margin:.35rem 0 0;font-weight:600}
.idw{position:relative;display:inline-block}
.idw .tip,.jt .tip{position:absolute;left:0;top:calc(100% + .3rem);z-index:6;width:max-content;max-width:min(22rem,calc(100vw - 3rem));padding:.4rem .6rem;border-radius:var(--radius);background:var(--background);color:var(--foreground);border:1px solid var(--border);font-size:.78rem;line-height:1.35;font-weight:500;overflow-wrap:anywhere;box-shadow:0 4px 14px var(--sh-tip);visibility:hidden;opacity:0;pointer-events:none;transition:opacity .12s}
.idw .tip::before{content:"";position:absolute;left:0;right:0;top:-.4rem;height:.4rem}
.idw .idtip{pointer-events:auto;user-select:all;-webkit-user-select:all}
.idw:hover .tip,.idw:focus-within .tip,.jt:hover .tip,.jt:focus-within .tip{visibility:visible;opacity:1}
.jt{position:relative;display:inline-block;flex:none}
.jmp{display:inline-flex;align-items:center;justify-content:center;width:1.9rem;height:1.9rem;border:1px solid var(--border);border-radius:var(--radius);background:var(--muted);color:var(--muted-foreground)}
.jmp:hover{border-color:var(--accent);color:var(--foreground)}
.jmp svg{width:1.1rem;height:1.1rem}
.modal .head .jrow{display:flex;align-items:flex-start;gap:.6rem}
.modal .head .jrow h2{flex:1}
.idc{cursor:pointer;user-select:all;-webkit-user-select:all}
.idc:hover{border-color:var(--accent);color:var(--foreground)}
.idc:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.plk{display:inline-flex;align-items:center;gap:.4rem;color:var(--foreground);text-decoration:none;overflow-wrap:anywhere}
.plk:hover{text-decoration:underline}
.plk svg{width:1.1rem;height:1.1rem;flex:none}
.panes{display:grid;grid-template-columns:minmax(0,1fr);overflow:auto;min-height:0;overscroll-behavior:contain}
.panes>div{min-width:0;padding:1rem 1.25rem}
.panes .left .cause{margin:.9rem 0 0;font-size:.9rem;white-space:pre-wrap;overflow-wrap:anywhere}
.panes .left{background:var(--background)}
.panes .right{border-top:1px solid var(--border)}
.dpill{display:flex;flex-wrap:wrap;align-items:center;gap:.6rem;margin:0 0 .9rem}
.dtext{margin:.25rem 0 1rem}
.sprite{position:absolute;width:0;height:0;overflow:hidden}
.asb{display:inline-flex;align-items:center;gap:.3rem;padding:.12rem .5rem .12rem .3rem;border-radius:99px;background:rgba(19,15,48,.82);color:#f4f2ff;border:1px solid rgba(199,187,255,.45);font-size:.72rem;font-weight:600;line-height:1.3;white-space:nowrap;vertical-align:middle}
.asl{width:1rem;height:1rem;flex:none}
.mbox{position:relative}
.mbox img{display:block;width:100%;height:auto;border-radius:var(--radius);background:#000}
.asb.ov{position:absolute;left:.5rem;pointer-events:none;z-index:1}
.asb.ov-video{bottom:3.25rem}
.asb.ov-image{bottom:.5rem}
.steps{margin:.9rem 0 0}
.steps .stt{margin:0 0 .4rem;font-size:.85rem;font-weight:700;color:var(--foreground)}
.steps ol{margin:0;padding:0 0 0 1.5rem;list-style:decimal}
.steps li{margin:.3rem 0;padding-left:.2rem;line-height:1.6;font-size:.92rem;color:var(--foreground);overflow-wrap:anywhere}
.steps li::marker{color:var(--muted-foreground);font-weight:600}
.plink{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;padding:1rem;border:1px solid var(--border);border-radius:var(--radius);background:var(--card)}
.ecard{display:block;margin:.75rem 0 0;padding:.75rem .9rem;background:var(--card);color:var(--foreground);border:1px solid var(--border);border-radius:.6rem;text-decoration:none;box-shadow:0 1px 2px var(--sh-sm)}
a.ecard:hover{border-color:var(--elink)}
a.ecard:focus-visible{outline:2px solid var(--elink);outline-offset:2px}
.ecard .eh{display:flex;align-items:center;gap:.4rem;font-size:.72rem;font-weight:600;color:var(--muted-foreground);margin:0 0 .5rem}
.ecard .gm{width:1.25rem;height:1.25rem;flex:none}
.ecard .er{display:flex;align-items:center;gap:.6rem;margin:0 0 .5rem}
.ecard .av{width:2rem;height:2rem;flex:none;border-radius:50%;background:#1a73e8;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:.95rem}
.ecard .who{min-width:0;flex:1}
.ecard .who strong{display:block;font-size:.88rem;color:var(--foreground);overflow-wrap:anywhere}
.ecard .when{font-size:.75rem;color:var(--muted-foreground)}
.ecard .esub{margin:0 0 .4rem;font-size:.9rem;font-weight:700;color:var(--foreground);overflow-wrap:anywhere}
.ecard .ex{margin:0 0 .35rem;font-size:.85rem;line-height:1.45;color:var(--foreground);overflow-wrap:anywhere;white-space:pre-line}
.ecard mark{background:var(--emark);color:var(--foreground);box-shadow:none;border-radius:2px;padding:0 .1rem;scroll-margin-top:.75rem}
.ecard .etx{max-height:22rem;overflow:auto;overscroll-behavior:contain;margin:.35rem 0 .35rem;padding:.5rem .6rem;border:1px solid var(--border);border-radius:.4rem;background:var(--background);font-size:.85rem;line-height:1.5;color:var(--foreground);overflow-wrap:anywhere}
.ecard .etx .att{margin:1rem 0 .4rem;border-top:1px solid var(--border);color:var(--foreground);font-size:.82rem}
.ecard .etx .listed{color:var(--muted-foreground)}
.ecard{position:relative}
.ecard .eh{padding-right:2rem}
.ecard .eopen{position:absolute;top:.5rem;right:.5rem;display:flex;align-items:center;justify-content:center;width:1.75rem;height:1.75rem;border-radius:.4rem;color:var(--elink)}
.ecard .eopen:hover{background:var(--muted)}
.ecard .eopen svg{width:1rem;height:1rem}
.ecard .eo{margin:.2rem .9rem .2rem 0}
.ecard .eo{display:inline-block;margin:.25rem 0 0;text-decoration:underline;font-size:.78rem;font-weight:600;color:var(--elink)}
.chips{display:flex;flex-wrap:wrap;gap:.4rem;margin:0 0 .75rem}
.chips a{padding:.25rem .7rem;border:1px solid var(--border);border-radius:99px;background:var(--muted);color:var(--muted-foreground);font-size:.8rem;text-decoration:none;max-width:100%;overflow-wrap:anywhere}
.chips a.on{background:var(--ask);border-color:var(--ask-edge);color:var(--foreground)}
.pvp iframe{display:block;width:100%;aspect-ratio:16/9;border:0;border-radius:var(--radius);background:#000}
.pvp .cap{margin:.5rem 0 0;font-size:.85rem;color:var(--muted-foreground);overflow-wrap:anywhere}
.pvp .open{display:inline-block;margin:.35rem 0 0;font-size:.85rem}
.pvp .steps:first-child{margin-top:0}
@media (min-width:48rem){
.panes{grid-template-columns:minmax(0,1fr) minmax(0,1.5fr);overflow:hidden;flex:1}
.panes>div{overflow:auto;overscroll-behavior:contain}
.panes .right{border-top:0;border-left:1px solid var(--border)}
}
footer{padding:1.5rem clamp(1rem,3vw,2.5rem) 2.5rem;color:var(--muted-foreground);font-size:.8rem}
.appr{white-space:normal;display:grid;gap:.4rem;justify-items:start}
.appr .ctl{position:relative;max-width:100%}
.appr form{margin:0}
.appr button,.appr .st{display:inline-block;max-width:100%;font:inherit;font-size:.78rem;line-height:1.3;text-align:left;overflow-wrap:anywhere;padding:.3rem .65rem;border-radius:99px;border:1px solid var(--border);background:var(--muted);color:var(--foreground)}
.appr button{cursor:pointer}
.appr button:hover{border-color:var(--accent)}
.appr button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.appr button[aria-pressed="true"],.appr .st.on{background:var(--done);border-color:var(--done-edge);color:var(--done-edge)}
.appr .st{color:var(--muted-foreground)}
.appr .spin{display:none;width:.8em;height:.8em;margin-right:.4rem;vertical-align:-.1em;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:appr-spin .7s linear infinite}
.appr button:active .spin,.appr button:focus:not(:focus-visible) .spin{display:inline-block}
@keyframes appr-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.appr .spin{animation:none;border-right-color:currentColor;border-style:dotted}}
.appr .st.on{color:var(--done-edge)}
.mappr{display:flex;flex:none;gap:.4rem;align-items:center}
.mappr .ctl{position:relative}
.mappr form{margin:0}
.mappr button,.mappr .st{display:inline-flex;align-items:center;justify-content:center;position:relative;width:2rem;height:2rem;padding:0;border-radius:var(--radius);border:1px solid var(--border);background:var(--muted);color:var(--muted-foreground)}
.mappr button{cursor:pointer;font:inherit}
.mappr button:hover{border-color:var(--accent)}
.mappr button:focus-visible,.mappr .st:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.mappr button[aria-pressed="true"],.mappr .st.on{background:var(--done);border-color:var(--done-edge);color:var(--done-edge)}
.mappr svg{width:1.1rem;height:1.1rem}
.mappr .tpcl{display:block;width:1.3rem;height:1.3rem;border-radius:50%;background:#fff;object-fit:contain}
.mappr [aria-pressed="true"] svg,.mappr .st.on svg{fill:currentColor;fill-opacity:.2}
.mappr .spin{display:none;position:absolute;inset:0;margin:auto;width:.9rem;height:.9rem;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:appr-spin .7s linear infinite}
.mappr button:active .spin,.mappr button:focus:not(:focus-visible) .spin{display:block}
.mappr button:active .ic,.mappr button:focus:not(:focus-visible) .ic{visibility:hidden}
@media (prefers-reduced-motion:reduce){.mappr .spin{animation:none;border-right-color:currentColor;border-style:dotted}}
.mappr .tip{position:absolute;right:0;top:calc(100% + .4rem);z-index:5;width:max-content;max-width:min(16rem,70vw);padding:.4rem .6rem;border-radius:var(--radius);background:var(--background);color:var(--foreground);border:1px solid var(--border);font-size:.78rem;line-height:1.35;overflow-wrap:anywhere;box-shadow:0 4px 14px var(--sh-tip);visibility:hidden;opacity:0;pointer-events:none;transition:opacity .12s}
.mappr .ctl:hover .tip,.mappr .ctl:focus-within .tip{visibility:visible;opacity:1}
.appr .tip{position:absolute;left:0;bottom:calc(100% + .4rem);z-index:5;width:max-content;max-width:min(18rem,80vw);padding:.4rem .6rem;border-radius:var(--radius);background:var(--background);color:var(--foreground);border:1px solid var(--border);font-size:.78rem;line-height:1.35;overflow-wrap:anywhere;box-shadow:0 4px 14px var(--sh-tip);visibility:hidden;opacity:0;pointer-events:none;transition:opacity .12s}
.appr .ctl:hover .tip,.appr .ctl:focus-within .tip{visibility:visible;opacity:1}
@media (max-width:40rem){
.modal{padding:.5rem}
.modal .sheet{max-height:calc(100dvh - 1rem)}
}
@media (min-width:64rem){
.has-need .spacer{display:block}
.task{grid-template-columns:minmax(12rem,1.1fr) 9.5rem minmax(0,1.5fr) minmax(0,1.5fr) 11.5rem 10.5rem;align-items:start;gap:1rem}
.has-need .task{grid-template-columns:minmax(12rem,1.1fr) 9.5rem minmax(0,1.4fr) minmax(0,1.4fr) 11.5rem minmax(0,1fr) 10.5rem}
.task>.cell.pillcell{padding-top:.1rem}
.appr .tip{left:auto;right:0}
}
@media print{
:root,html[data-theme]{${LIGHT_TOKENS};--background:#fff}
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

/** The one status pill used by rows and modals: Done green, In progress amber, Waiting orange, To do neutral. */
export function statusPill(task: ReportTask): string {
  const showBar = task.percent !== null && (task.status === "in_progress" || task.status === "waiting");
  return `<span class="pill s-${task.status}">${escapeHtml(STATUS_LABEL[task.status])}${showBar ? ` ${task.percent}%` : ""}</span>`;
}

const AS_LOGO_SPRITE =
  '<svg class="sprite" aria-hidden="true" focusable="false"><symbol id="as-logo" viewBox="0 0 40 40"><defs>' +
  '<linearGradient id="as-bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2a1260"/><stop offset="1" stop-color="#130f30"/></linearGradient>' +
  '<linearGradient id="as-dot" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c7bbff"/><stop offset="1" stop-color="#8b6bff"/></linearGradient></defs>' +
  '<rect x="2" y="2" width="36" height="36" rx="9" fill="url(#as-bg)"/>' +
  '<g fill="url(#as-dot)"><circle cx="8" cy="8.5" r="2.6"/><circle cx="33" cy="9.5" r="2.6"/><circle cx="7" cy="32" r="2.6"/><circle cx="33.5" cy="30.5" r="2.3"/></g>' +
  '<path d="M11 21 L16.5 26.5 L29.5 10.5" fill="none" stroke="#4ade80" stroke-width="5.6" stroke-linecap="round" stroke-linejoin="round"/></symbol></svg>';

/** Inline "Agent Swarm" badge (logo plus text) for links, list items and chooser entries. */
export function swarmBadge(): string {
  return '<span class="asb"><svg class="asl" aria-hidden="true" focusable="false"><use href="#as-logo"></use></svg><span>Agent Swarm</span></span>';
}

/** Overlay badge pinned to the bottom-left of a media box; above the control bar for video. */
export function swarmOverlay(kind: "video" | "image"): string {
  return `<span class="asb ov ov-${kind}"><svg class="asl" aria-hidden="true" focusable="false"><use href="#as-logo"></use></svg><span>Agent Swarm</span></span>`;
}

type ProofItem = { kind: "video"; v: ProofVideo } | { kind: "image" | "run"; x: ProofExtra };

function proofItems(task: ReportTask): ProofItem[] {
  const items: ProofItem[] = [
    ...task.videos.map((v): ProofItem => ({ kind: "video", v })),
    ...(task.extras ?? []).map((x): ProofItem => ({ kind: x.kind, x })),
  ];
  return items.slice(0, MAX_PROOF_ITEMS);
}

function itemSource(it: ProofItem): ProofSource {
  return it.kind === "video" ? it.v.source : it.x.source;
}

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

/** Mark ids: "mk-" inside the email modal, "dmk-" inside the done-modal transcript (distinct, so ids stay unique). */
function markIdFor(task: ReportTask, prefix: "mk" | "dmk" = "mk"): (n: number) => string {
  const base = `${prefix}-${anchorId(task.anchor)}`;
  return (n) => (n === 0 ? base : `${base}-${n + 1}`);
}

const JUMP_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="m6 13 6 6 6-6"/></svg>';

/** Icon-only jump link (to the highlighted request) with a CSS-only tooltip; no script. */
function jumpIcon(mark: string, show: boolean): string {
  if (!show) return "";
  return (
    `<span class="jt"><a class="jmp" href="#${mark}" aria-label="Jump to the report's highlighted request." aria-describedby="${mark}-jt">${JUMP_ICON}</a>` +
    `<span class="tip" role="tooltip" id="${mark}-jt">Jump to the report&#39;s highlighted request.</span></span>`
  );
}

function renderModal(task: ReportTask, email: ReportEmail, doneFrag: string | null, open: boolean): string {
  const id = modalId(task);
  const back = closeHref(task);
  const date = formatReportDate(email.date);
  const ranges = highlightsFor(task, email);
  const markId = markIdFor(task);
  return (
    `<div class="modal${open ? " is-open" : ""}" id="${id}" role="dialog" aria-modal="true" aria-labelledby="${id}-t">` +
    `<a class="backdrop" href="${back}" tabindex="-1" aria-hidden="true"></a>` +
    `<div class="sheet"><div class="head"><div><div class="jrow">${jumpIcon(markId(0), ranges.length > 0)}<h2 id="${id}-t">${escapeHtml(email.subject)}</h2></div>` +
    `<p class="meta">${escapeHtml(email.sender)}${date ? ` &middot; ${escapeHtml(date)}` : ""}</p>` +
    (doneFrag !== null ? ` <a class="jump" href="${escapeHtml(doneHref(task, 0, doneFrag))}">See what was done</a>` : "") +
    ` ${linkToThis(askHref(task))}` +
    `</div><a class="close" href="${back}">Close</a></div>` +
    `<div class="mbody">${emailContentHtml(email, ranges, markId)}</div></div></div>`
  );
}

function hasMark(task: ReportTask, email: ReportEmail | undefined): boolean {
  return !!email && highlightsFor(task, email).length > 0;
}

/** Total bytes of duplicated email text allowed in modals before falling back to links. */
const MAX_MODAL_BYTES = 1_500_000;
/** Total bytes of full-email transcripts allowed across all "What was done" modals. */
const MAX_DONE_TRANSCRIPT_BYTES = 400_000;

/** A request gets a "What was done" modal when it has a done writeup OR proof items (the video is optional). */
function hasDone(task: ReportTask): boolean {
  return !!task.proof?.trim() || proofItems(task).length > 0;
}

function doneModalId(task: ReportTask): string {
  return `done-${anchorId(task.anchor)}`;
}

function whenCell(at: string | null | undefined, on: string | null): string {
  return escapeHtml(formatPrettyWhen(at, on)) || "&mdash;";
}

/** Requested / Created / Completed as a list-row column. */
function datesDl(task: ReportTask): string {
  return (
    `<dl class="dates">` +
    `<div><dt>Requested</dt><dd>${whenCell(task.requestedAt, task.requestedOn)}</dd></div>` +
    `<div><dt>Created</dt><dd>${whenCell(task.createdAt, task.createdOn)}</dd></div>` +
    `<div><dt>Completed</dt><dd>${whenCell(task.completedAt, task.completedOn)}</dd></div></dl>`
  );
}

/** The same three dates as one horizontal row in the modal header; Completed wears the green badge. */
function datesRow(task: ReportTask): string {
  const done = formatPrettyWhen(task.completedAt, task.completedOn);
  return (
    `<dl class="dates hrow">` +
    `<div><dt>Requested</dt><dd>${whenCell(task.requestedAt, task.requestedOn)}</dd></div>` +
    `<div><dt>Created</dt><dd>${whenCell(task.createdAt, task.createdOn)}</dd></div>` +
    `<div><dt>Completed</dt><dd>${done ? `<span class="pill s-done">${escapeHtml(done)}</span>` : "&mdash;"}</dd></div></dl>`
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

/**
 * Server-addressable modal state: ?ask=<n> opens the email modal, ?done=<n>
 * (with optional proof=<anchor>.<i>) the "What was done" modal. <n> is the
 * request number, digits only; anything else is ignored. The URL carries no
 * authority (the access check runs first) and nothing from it is echoed.
 */
export interface OpenState {
  ask: string | null;
  done: string | null;
  proof: ProofSelection | null;
}

const NUM_PARAM_RE = /^\d{1,6}$/;

export function parseOpenState(sp: URLSearchParams): OpenState {
  const num = (k: string) => {
    const v = sp.get(k);
    return v !== null && NUM_PARAM_RE.test(v) ? v : null;
  };
  const done = num("done");
  return { ask: done ? null : num("ask"), done, proof: parseProofParam(sp.get("proof")) };
}

/** Canonical query ("" or "?done=7&proof=task-7.1"), rebuilt only from validated parts, safe to put in a redirect. */
export function openQuery(st: OpenState): string {
  if (st.done) return `?done=${st.done}${st.proof ? `&proof=${st.proof.anchor}.${st.proof.index}` : ""}`;
  if (st.ask) return `?ask=${st.ask}`;
  return "";
}

function taskNum(task: ReportTask): string | null {
  const m = /^task-(\d{1,6})$/.exec(task.anchor);
  return m ? m[1] : null;
}

/** Shareable URL that opens this request's email modal (optionally scrolled to a fragment). */
function askHref(task: ReportTask, frag = ""): string {
  const n = taskNum(task);
  return n ? `?ask=${n}${frag}` : `${frag || `#${modalId(task)}`}`;
}

/** Shareable URL that opens the "What was done" modal, optionally with proof item i selected. */
function doneHref(task: ReportTask, i?: number, frag = ""): string {
  const n = taskNum(task);
  const a = anchorId(task.anchor);
  if (!n) return i === undefined ? `#${doneModalId(task)}` : `?proof=${a}.${i}#${doneModalId(task)}`;
  return `?done=${n}${i === undefined ? "" : `&proof=${a}.${i}`}${frag}`;
}

/**
 * Close returns to the request with a hash-only link, so nothing is fetched. A
 * server-opened modal (is-open from ?ask/?done) hides in CSS as soon as the
 * hash points at a task or email row (see REPORT_CSS), and the query stays.
 */
export function closeHref(task: ReportTask): string {
  return `#${anchorId(task.anchor)}`;
}

function linkToThis(href: string | null): string {
  return href && href.startsWith("?") ? `<a class="lti" href="${escapeHtml(href)}">Link to this item</a>` : "";
}

function itemLabel(it: ProofItem, i: number): string {
  if (it.kind === "video") return it.v.caption ?? `Video ${i + 1}`;
  return it.x.caption ?? (it.kind === "image" ? `Image ${i + 1}` : `Run ${i + 1}`);
}

/** "Steps in this video": numbered, escaped plain text. Nothing at all when there are no steps. */
function stepsHtml(steps: string[], what: "video" | "image"): string {
  if (steps.length === 0) return "";
  return `<div class="steps"><h3 class="stt">Steps in this ${what}</h3><ol>${steps.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ol></div>`;
}

/** Task-id badge: the real Forge task id, short form "#1A2B3C4D"; falls back to the title's own "#n" when a task has no id. */
function idBadge(task: ReportTask, fallback: string): string {
  const short = shortTaskId(task.id);
  const label = short ? `#${short}` : fallback;
  return label ? `<span class="idb" title="Task ID">${escapeHtml(label)}</span>` : "";
}

/**
 * Task id for the done modal header: only a "#" shows, left of the title; the full Forge id is in a
 * CSS-only tooltip (hover / focus-within). No script is allowed (CSP
 * script-src 'none'), so a one-click clipboard copy is impossible: the id is
 * user-select:all, so one click selects all of it and Cmd/Ctrl-C copies it.
 */
function idCopy(task: ReportTask, _fallback: string): string {
  const full = typeof task.id === "string" ? task.id.trim() : "";
  if (!full) return "";
  const tid = `tip-id-${anchorId(task.anchor)}`;
  return (
    `<span class="idw ctl"><span class="idb idc" tabindex="0" aria-label="Task ID" aria-describedby="${tid}">#</span>` +
    `<span class="tip idtip" role="tooltip" id="${tid}">${escapeHtml(full)}</span></span>`
  );
}

const FORGE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 20h18"/><path d="M6 20v-3h12v3"/><path d="M8 17v-3h8v3"/><path d="M5 10h8l3 2h3v2h-3"/><path d="M5 10V7h6v3"/></svg>';

const DONE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.5"/></svg>';

const CLOSE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6l12 12"/><path d="M18 6L6 18"/></svg>';

/** Captions that merely repeat the task text are dropped: the description lives in the modal header only. */
function captionHtml(caption: string | null, dups: string[]): string {
  return caption && !dups.includes(caption.trim().toLowerCase()) ? `<p class="cap">${escapeHtml(caption)}</p>` : "";
}

function proofPane(task: ReportTask, it: ProofItem, i: number, dups: string[]): string {
  const a = anchorId(task.anchor);
  const label = itemLabel(it, i);
  const link = (href: string, text: string) =>
    `<a class="open" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
  if (it.kind === "video") {
    const v = it.v;
    return (
      `<div class="pvp"><div class="mbox">` +
      `<iframe src="${escapeHtml(v.embedUrl)}" title="${escapeHtml(`Proof video for ${a}: ${label}`)}" loading="lazy" ` +
      `referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin" allow="fullscreen" allowfullscreen></iframe>` +
      (v.source === "agent-swarm" ? swarmOverlay("video") : "") +
      `</div>` +
      captionHtml(v.caption, dups) +
      stepsHtml(v.steps, "video") +
      link(v.watchUrl, "Open in Snap Shoot Share") + `</div>`
    );
  }
  const x = it.x;
  const cap = captionHtml(x.caption, dups);
  if (it.kind === "image" && x.src) {
    return (
      `<div class="pvp"><div class="mbox">` +
      `<img src="${escapeHtml(x.src)}" alt="${escapeHtml(`Proof image for ${a}: ${label}`)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">` +
      (x.source === "agent-swarm" ? swarmOverlay("image") : "") +
      `</div>${cap}${stepsHtml(x.steps, "image")}${link(x.href, "Open image")}</div>`
    );
  }
  const text = it.kind === "run" ? "Open run in Agent Swarm" : "Open image in Agent Swarm";
  return `<div class="pvp"><div class="plink">${x.source === "agent-swarm" ? swarmBadge() : ""}${link(x.href, text)}</div>${cap}</div>`;
}

function initialOf(name: string): string {
  const ch = Array.from(name.trim()).find((c) => /[\p{L}\p{N}]/u.test(c));
  return ch ? ch.toUpperCase() : "?";
}

function clip(t: string, max: number): string {
  const one = t.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}\u2026` : one;
}

const OPEN_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';

const GMAIL_MARK =
  '<svg class="gm" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="1.5" y="4.5" width="21" height="15" rx="2.5" fill="#fff" stroke="#dadce0"/>' +
  '<g fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 17V8.5" stroke="#4285f4"/><path d="M5 8.5L12 14" stroke="#ea4335"/>' +
  '<path d="M12 14L19 8.5" stroke="#fbbc04"/><path d="M19 8.5V17" stroke="#34a853"/></g></svg>';

/**
 * The request as a small light "email" card: header, sender avatar and name,
 * subject, date, then the highlighted passages (or the client wording when
 * nothing matched). The whole card links to the full email when one exists.
 * "Gmail" is shown only when the thread's mailbox provider is Gmail. No
 * address, no remote image.
 */
function emailCard(task: ReportTask, email: ReportEmail | undefined, href: string | null, full = true): string {
  const wording = task.clientWording ? clip(task.clientWording, 400) : "";
  const ranges = email ? highlightsFor(task, email) : [];
  let excerpt = "";
  if (email && !full) {
    excerpt = ranges
      .slice(0, 4)
      .map((r) => {
        const raw = email.sections[r.section]?.text.slice(r.start, r.end) ?? "";
        return clip(raw.replace(/^[\s\u2022\-*]+/, ""), 280);
      })
      .filter(Boolean)
      .map((t) => `<div class="ex"><mark>${escapeHtml(t)}</mark></div>`)
      .join("");
  }
  if (!excerpt) excerpt = `<div class="ex">${wording ? escapeHtml(wording) : "&mdash;"}</div>`;
  if (!email) {
    const day = formatPrettyDay(task.requestedOn);
    return `<div class="ecard"><p class="eh">Request${day ? ` &middot; ${escapeHtml(day)}` : ""}</p>${excerpt}</div>`;
  }
  const open = href
    ? `<a class="eopen" href="${escapeHtml(href)}" aria-label="Open full email" title="Open full email">${OPEN_ICON}</a>`
    : "";
  const dmk = markIdFor(task, "dmk");
  const jump = full && ranges.length > 0 ? `<a class="eo" href="#${dmk(0)}">Jump to your request</a>` : "";
  // The same rendering function as the full-email modal: one code path for escaping and scrubbing.
  const body = full
    ? `<div class="etx" tabindex="0" role="region" aria-label="${escapeHtml(`Full email: ${email.subject}`)}">${emailContentHtml(email, ranges, dmk)}</div>`
    : excerpt;
  const date = formatReportDate(email.date);
  return (
    `<div class="ecard">${open}` +
    `<p class="eh">${email.gmail ? GMAIL_MARK + "Email &middot; Gmail" : "Email"}</p>` +
    `<div class="er"><span class="av" aria-hidden="true">${escapeHtml(initialOf(email.sender))}</span>` +
    `<span class="who"><strong>${escapeHtml(email.sender)}</strong>${date ? `<span class="when">${escapeHtml(date)}</span>` : ""}</span></div>` +
    `<p class="esub">${escapeHtml(email.subject)}</p>${jump}${ranges.length === 0 && full ? excerpt : ""}${body}</div>`
  );
}

/**
 * The "What was done" modal. Header: icon and title, the Forge id then the task
 * subject (itself the permalink), the task description and a row of dates, and
 * an X close. Body: two panes, the request as an email card (left) and the proof
 * (right; the first video and its steps are shown straight away; chips switch
 * between several). The sheet is resizable (CSS resize). No script. Only the ONE selected
 * (default: first) item of each request is emitted as an iframe or image,
 * never the others, so a request with many proofs starts one load, not many.
 */
function renderDoneModal(task: ReportTask, card: string, sel: ProofSelection | null, open: boolean, appr: ApprCtx): string {
  const id = doneModalId(task);
  const a = anchorId(task.anchor);
  const back = closeHref(task);
  const items = proofItems(task);
  const showBar = task.percent !== null && (task.status === "in_progress" || task.status === "waiting");
  const picked = sel && sel.anchor === a && sel.index < items.length ? sel.index : null;
  const current = picked ?? 0;
  const { num, rest } = splitNumber(task.title);
  const dups = [rest, task.proof ?? ""].map((t) => t.trim().toLowerCase()).filter(Boolean);
  const chooser =
    items.length > 1
      ? `<div class="chips">${items.map((it, i) => `<a class="${i === current ? "on" : ""}" href="${escapeHtml(doneHref(task, i))}"${i === current ? ' aria-current="true"' : ""}>${i + 1}. ${escapeHtml(itemLabel(it, i))}${itemSource(it) === "agent-swarm" ? ` ${swarmBadge()}` : ""}</a>`).join("")}</div>`
      : "";
  const cause = task.cause ?? splitCause(task.proof).cause;
  const proofRest = splitCause(task.proof).rest;
  const causeBadge = cause ? `<div class="did cause"><strong>Cause</strong> ${text(cause)}</div>` : "";
  const player = items.length > 0 ? proofPane(task, items[current], current, dups) : `<p class="empty">No proof video was attached to this request.</p>`;
  // Done is shown by the green Completed date; any other status keeps its pill (and bar).
  const statusLine =
    task.status === "done"
      ? ""
      : `<div class="dpill">${statusPill(task)}</div>` +
        (showBar ? `<progress max="100" value="${task.percent}" aria-label="Progress ${task.percent}%"></progress>` : "");
  return (
    `<div class="modal${open ? " is-open" : ""}" id="${id}" role="dialog" aria-modal="true" aria-labelledby="${id}-t">` +
    `<a class="backdrop" href="${back}" tabindex="-1" aria-hidden="true"></a>` +
    `<div class="sheet wide"><div class="head"><div class="hmain"><h2 class="dh" id="${id}-t">${DONE_ICON}What was done</h2>` +
    `<p class="subj">${idCopy(task, num)}<a class="plk" href="${escapeHtml(doneHref(task, picked ?? undefined))}" aria-label="${escapeHtml(`Link to this item: ${rest}`)}" title="Link to this item">${FORGE_ICON}<span>${escapeHtml(rest)}</span></a></p>` +
    (proofRest ? `<div class="did">${text(proofRest)}</div>` : "") +
    statusLine +
    datesRow(task) +
    `</div>${modalApprovals(task, appr)}<a class="close x" href="${back}" aria-label="Close" title="Close">${CLOSE_ICON}</a></div>` +
    `<div class="panes"><div class="left">${card}${causeBadge}</div>` +
    `<div class="right">${chooser}${player}</div>` +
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
  /** Fragment of this request's mark inside the done-modal transcript ("" when none). */
  doneFrag: string;
  /** Approval toggles: interactive only with a token + CSRF value; otherwise read-only status. */
  appr: ApprCtx;
}

interface ApprCtx {
  token: string | null;
  csrf: string | null;
  approvals: ReportApprovals;
  clientName: string;
}

const SIDES: ApprovalSide[] = ["tpc", "client"];

function approvalCell(task: ReportTask, ctx: ApprCtx): string {
  const a = anchorId(task.anchor);
  const interactive = !!(ctx.token && ctx.csrf && task.id);
  const granted = ctx.approvals[task.id] ?? {};
  const controls = SIDES.map((side) => {
    const who = side === "tpc" ? "TPC" : ctx.clientName;
    const entry = granted[side];
    const tipId = `tip-${a}-${side}`;
    const when = entry ? formatLaDateTime(entry.at) : "";
    const tipText = entry
      ? `Approved${entry.by ? ` by ${escapeHtml(entry.by)}` : ""}${when ? ` &middot; ${escapeHtml(when)}` : ""}`
      : "";
    const tip = entry ? `<span class="tip" role="tooltip" id="${tipId}">${tipText}</span>` : "";
    if (!interactive) {
      // Public / signed-out: a read-only status, never a control.
      const label = entry ? `&#10003; Approved by ${escapeHtml(who)}` : `Not approved by ${escapeHtml(who)}`;
      return `<div class="ctl"><span class="st${entry ? " on" : ""}"${entry ? ` tabindex="0" aria-describedby="${tipId}"` : ""}>${label}</span>${tip}</div>`;
    }
    const label = entry ? `&#10003; Approved by ${escapeHtml(who)}` : `Approve (${escapeHtml(who)})`;
    return (
      `<div class="ctl"><form method="post" action="/report/${escapeHtml(ctx.token!)}">` +
      `<input type="hidden" name="op" value="approve"><input type="hidden" name="task" value="${escapeHtml(task.id)}">` +
      `<input type="hidden" name="side" value="${side}"><input type="hidden" name="value" value="${entry ? "0" : "1"}">` +
      `<input type="hidden" name="a" value="${escapeHtml(a)}"><input type="hidden" name="csrf" value="${escapeHtml(ctx.csrf!)}">` +
      `<button type="submit" aria-pressed="${entry ? "true" : "false"}"${entry ? ` aria-describedby="${tipId}"` : ""}><span class="spin" aria-hidden="true"></span>${label}</button></form>${tip}</div>`
    );
  }).join("");
  return `<div class="cell appr"><span class="lab">Approvals</span>${controls}</div>`;
}

const TPC_LOGO_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAABGdBTUEAALGPC/xhBQAAACBjSFJNAAB6JgAAgIQAAPoAAACA6AAAdTAAAOpgAAA6mAAAF3CculE8AAAA8mVYSWZNTQAqAAAACAAHARIAAwAAAAEAAQAAARoABQAAAAEAAABiARsABQAAAAEAAABqASgAAwAAAAEAAgAAATEAAgAAACIAAAByATIAAgAAABQAAACUh2kABAAAAAEAAACoAAAAAAAAASwAAAABAAABLAAAAAFBZG9iZSBQaG90b3Nob3AgQ0MgMjAxNyAoV2luZG93cykAMjAxNzowMTozMSAxNzo1ODozNgAABJAEAAIAAAAUAAAA3qABAAMAAAABAAEAAKACAAQAAAABAAAAMKADAAQAAAABAAAAMAAAAAAyMDE3OjAxOjMxIDEwOjQ0OjMwAMwnkp0AAAAJcEhZcwAALiMAAC4jAXilP3YAAAPLaVRYdFhNTDpjb20uYWRvYmUueG1wAAAAAAA8eDp4bXBtZXRhIHhtbG5zOng9ImFkb2JlOm5zOm1ldGEvIiB4OnhtcHRrPSJYTVAgQ29yZSA2LjAuMCI+CiAgIDxyZGY6UkRGIHhtbG5zOnJkZj0iaHR0cDovL3d3dy53My5vcmcvMTk5OS8wMi8yMi1yZGYtc3ludGF4LW5zIyI+CiAgICAgIDxyZGY6RGVzY3JpcHRpb24gcmRmOmFib3V0PSIiCiAgICAgICAgICAgIHhtbG5zOnhtcD0iaHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wLyIKICAgICAgICAgICAgeG1sbnM6ZXhpZj0iaHR0cDovL25zLmFkb2JlLmNvbS9leGlmLzEuMC8iCiAgICAgICAgICAgIHhtbG5zOnRpZmY9Imh0dHA6Ly9ucy5hZG9iZS5jb20vdGlmZi8xLjAvIj4KICAgICAgICAgPHhtcDpDcmVhdG9yVG9vbD5BZG9iZSBQaG90b3Nob3AgQ0MgMjAxNyAoV2luZG93cyk8L3htcDpDcmVhdG9yVG9vbD4KICAgICAgICAgPHhtcDpNb2RpZnlEYXRlPjIwMTctMDEtMzFUMTc6NTg6MzY8L3htcDpNb2RpZnlEYXRlPgogICAgICAgICA8eG1wOkNyZWF0ZURhdGU+MjAxNy0wMS0zMVQxMDo0NDozMDwveG1wOkNyZWF0ZURhdGU+CiAgICAgICAgIDxleGlmOlBpeGVsWERpbWVuc2lvbj4yNDA8L2V4aWY6UGl4ZWxYRGltZW5zaW9uPgogICAgICAgICA8ZXhpZjpDb2xvclNwYWNlPjE8L2V4aWY6Q29sb3JTcGFjZT4KICAgICAgICAgPGV4aWY6UGl4ZWxZRGltZW5zaW9uPjI0MDwvZXhpZjpQaXhlbFlEaW1lbnNpb24+CiAgICAgICAgIDx0aWZmOlJlc29sdXRpb25Vbml0PjI8L3RpZmY6UmVzb2x1dGlvblVuaXQ+CiAgICAgICAgIDx0aWZmOlhSZXNvbHV0aW9uPjMwMDwvdGlmZjpYUmVzb2x1dGlvbj4KICAgICAgICAgPHRpZmY6WVJlc29sdXRpb24+MzAwPC90aWZmOllSZXNvbHV0aW9uPgogICAgICAgICA8dGlmZjpPcmllbnRhdGlvbj4xPC90aWZmOk9yaWVudGF0aW9uPgogICAgICA8L3JkZjpEZXNjcmlwdGlvbj4KICAgPC9yZGY6UkRGPgo8L3g6eG1wbWV0YT4KexmR2gAADIpJREFUaAXtWXdslOcZf274zts+773Zdgw4wSWQEBrIaBrUtGqiQkuootAhRa3oXw2VqkotiKpJ1apNFdR/kiahKIvQACGYYYxZZhmMjW08OXz22XjPu/N9/f3e83e92BBf6FIkXum5bz3v+z57vCdyb9yTwD0JfKklYPhPUa9pWhLWWgooAcwHpAIiABwjAAfgGuA84ILBYHDi+v8dINoEeAzwtub1duIa5FC4bwOZc03/Dhd3rQFsvBYbbwWsIgEawN7RJTccXdLT1y9j4xPi9Xr5SUxGo4RaLRJvi5XM1GTJSEsWo8G/dTlQfgONHFLIX/DHv0qw80C4DbjbAJsBxoGhYblQc03abjok1GKVtOQESUqIk+jICLGCaA6Xyy2DwyPS1dMrjq5uxVwmmCgpWiCx0VHgXtPEYHgdqFvBSK+aFOTPF2IA+yzCum8ASjyeSTl14bLUN7dJfnaGFC+YI3GxMUFt2zcwKFeuXZeGlnbJy0yXlcuWiCXEzLn0j+fBxNWgFgJS0AyA+AeA/z4gk4uPjI3J9Va7IiAqMpyvlCBpNhTo7QYIEyPMiVeO0bFxqai6KDc7u+WJVcuhvUS+vgH4FnCq+PDSS3+0jnrbUkyR5v6dO3YM8F3gCMqBQNBCUHUAO6f3Dw7KO+/vlZioSCmcVyBWS4iydRJO4mYDnXgSEQKpF2RnSlREuBw8flrCwkIlMc5GNX49Jbeg1WJL3TDq6Xt1zO36+fiYZ9N9y5YXFi1f2VBz9lSPzsSsGgDxtPny6tr6orjYaPn7no/l7Plq+fOOX8HW4xXxJNrlcsl1mERjS6vcdHTK0PCoxERHytz8XDiwVeLjYmV83CVNrW1w9k4JCw2VBXPz5f7FReo7faT89AVZVbpUDleclHf37heXx+OLDggRZNxkMlG7vSajacOu13//CZkIhoGdwHtx67ZXJBKO2dDUIhFhYbLt5Z+JBU46MjIqdY1NsudAmSLe7XZjUZqKwW9K3NxsNsnkpFc8k5P+TY1GExjMkUceLJUoaHQYa52quiBX6uqBr3yCNPq1Ci17jCaTGQufMxstT+7a+UrPv7AU6md/wO2jePNCp7NHhkdHFfG6tLduf1VJf2R0TPoGYJowezNMgiFTJz7QFbCWIsQKKZIhHwg00i71EAqDApk0GowSAuLpRZwDhrVQi6UB73eHWa3vuwzeSKPXm2s0eBcApeKODGAyv/0SYKytb4RZdEGCkB5s3Q3V2mEm+uDGPmVS1dyYX6hc5AHcq0e+IeH8FDAokOjwMMnOSIPkG2AmRvV10guGTCHy6PJlbcnRiSvXr3/ab/dAOKkvcUcGgLAa8NDA4JDs3rtPOW1v/4CPAJ2QqSslRTK9U1ImBz6iYUZTd7yaYTK0YwqA+D5GfXli47PflEs1tbK/rBymNCIJNpv8cNN6eaC4KBuSW7J+vdw20d2ZAU37wdiES9567yPpgPTDISU64wScFWWDsmUERDFR7bB3StdqDpHxiQlFpBfa4tCl7/VqkpBoU0nMNeTGF98cYjArR0VEyHeeeVrWPrxC+iE0qhL69KnNbP4+JgTPACSaWlZx8qHdH+5TEaUgN0ssFot03+oVqtYWEyPpqSnwgUn4RSvi+ZhKYmTQecuFCGOVnt4+RRi1Q82Qk5CQEBkYHCZfavCbBWE4KjISUYrBTiQO5UZCfJz09g/Knk+PqTxjMhrWADcRQupWSAE/t9fA5GQJVJiUnZEqxYvmK+fLQcacV5Cnpr7zwV7pgzmFIxpBUEr6L2x4Vnbv2ae09Nw3nlI+MwLHZ6RhWVGQmy2pyUnyu9f+KgM3h5Sj8pnMO7t75HLtNSldWqwCA7XJkB2OvOBwdktGqspwrHJV6AygX27PgMlUvLhwgcRDEuMoygpyMhWRnHjwaIVUX62TdY+tweJOSU5MkNiYaEUgS4TsjHR5ag3d5/bjJ5s3yZu7P5DmthvQxpCsfWSlHCo/ITvf3CVz83LUWkyK9JXUxHhVHIIBLnZbBvy7QEVmgHUK3sFV23+kUkOhxlvN4/Goa8XpKu2td/eoe/5gMwX2Doe27nubtX2Hjvq/fd7Nb/+0U/vpL36tIbJpjc2t2nd/vEXb/oe/qLWQS9TU2sZmbW/ZcX0Z0qTTN1Pw+LgdUIcVGgAuzvrw4DHN3unk7axj78EybcOPtmj9A4Oz4ra039Be3PKy1mbv8OMiTCsmKs6c879D9aq9d+CI71nR5G3EQx1guy75QE5YpM2vb26VTpS8tO2G602I+25pgonQD/mOP7zwmZ5Je4UE5aNPypQJ1FxrUBlXeS0n+BCJrHBb2+3y0cHDMg8lRrv9poAZxiMUh6PiQhaHdmUSYdaAhDY4PCyNoOH4qQg+h8AnCkqKC7lUFn84SIsa4OoN3GwkMYz3DI2oOZRTkVZFPG7UvW/KZ+6Z+omjYnwAHvF9wzeTGzL0kmiYJfjDe77EhcUdIxYTJl8qXCQ2liDMI8zQxYsWcp+/QXAbuW6gBvgsc+BIX4Lhl8sMBs5crBEHwhpjempSvCrc8rIy0HXVqZYQjqVqlhJEKab9iqpLSPkmlNb5as7Jc3iGpFhV1je3SyfWssVESXpKslytbxIPckcWogorzaWF85VUKbAmRKV8lNbs2ljZZqalSFX1VUlJSpBLV+sV3hLgJ6PbCxy+wiPgTX5WmircstHyTSCrXsGmDS1tcr3NjsVvqSxpQ5kcGRGGIm5IWMwlJ9hUKXyk8izq+wyJg88cP3tRhcA0EGB3OFXeSEqIVWaTkZqEyvWGz3ywd09vv3x8+IR0wPdYRuz6x6eqTW2xO8QJhuhHORkpUnbiTAClvtsZDDALhqNWT0IMjggPR10/ovpYLkKHpc3yakFWZSF2q29AEXjf/Hxlv8ykzAu+egfnKGg5+9E3z0E2t8XGSiTWTMQeXI/MszSpRH/BbuwkWtQJ9M9zgcse2+eLOBBAZo9DbURfmBp0DzVmmBDfsrdlWcymnL3uwrm5UllVLdHonGgubAGz0vrQxIfIYnwvXbIIDmhRJcTRk1UqCdGEmqC1gpxCpUHWN2FYj00OhRARHiplFWfUAYAZppgJzTu6fRrOhvnQJC/CdCJRg9U2NEHD5+Ur2Gdq+H3Az4kehYjgdruUHbMA42bMih42KmBKRQi8M0MD1ASfWePog2bHCEaG2NzQH5Dupup9RBmWyXjHkwquTeAzgWvpc/iMjygaPUryFCj3nBpvYu/neT9DA1QpVeX2TOCzjz8DHM7HBMrgKZaJxwdqxIGGpxPSy05PUVrwTmqYP6YYdKNR4eA0zyTnoHx2M877ZafMjTmAWHzNUmIMDT9Dp/8d1nGDQbaigWMGA5VnzksrEgw59u1hUPVQFyrRHDQdlBiHLr0eOHJiXJw4URexXcxISVLbKoqBqhOq4yuysTCf+U3fAwUJFvW1j632DklAD01f1Afx2fR/e93XWOX6uQ9kQJ1CffWh5foc/5UO+d7+w1KEUwjapj4u1zUKD7ZKlxTKxZp6OG+UzMvL1j/f1bUe5bmYLPLc02tVoLjDIn5bCmSgAsh+zqYmUty5yIClPLchE7FwQlaHbFyolTUrlklz+01V+rIx4T3NgZUp+wIr+ohxNEY2RCY6Muc7nLfUCR7xeTIXhXKbg6ZYjvD7zOOrdeIZN1sA0+kirWpM/6C/91+hulg8HAUsvoGzzwPHKuXJ1SvQ8sWqKHE/jgeHELuZJxxdPTi5CFffGA6ZN6IQNkfHx2EOViQxrzoDGhgaUc0OLWF5SZFKlswBHx+ukLUrSyU3K537XwKsBk4/H+40ZmWAE8HEQlwOAjLacabzSfkphLRCsUVHq6RHSVOSutTZHvJwtwZJMBfhkTmDgYF2zuaGZkfzWzgnTx1LXkWYrDxXHUi8HXs9DuJrcf3cERQDXAFM+I8W2e5REyTmYcR7ntJNH/Qbmg5P3aYPlgs0Jzr8EeSNfrSZTzzyIIIBlf3Zo8Xpc6c/B80AJ4IJZpI3ACUMRmcv1UgNpJcOQpjwUpC9aRazjVaUCNdwFtSBhDi/IBfaLFK5A/P+e4e7OlFggt33NsBmgJGmUo3znOutqOtBfGK8TZJRKkRDKzw35aA/8OiQdY0Tjk/m82DnxQvnwv5VqGSNsBPwMtbo45xgx+ziusNKYGQtPm0FrNJRnLf6UGY4pRsnEqxzeNrGwSQYgZKAsZ1mM62iLAfKXf/BoTa42x8wYQTwbyL+XeQABDuIq//FNKOg/CL03LUGpm8Cgr58f/JNZ+Le8z0J3JPA/14C/wSXDw5I9Ar/IgAAAABJRU5ErkJggg==";
/** The real The Portland Company mark (raster, inlined as a data: URI; CSP img-src allows data:). */
const TPC_ICON = `<img class="ic tpcl" src="data:image/png;base64,${TPC_LOGO_PNG_B64}" alt="" width="20" height="20" decoding="async">`;
const CLIENT_ICON =
  `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/></svg>`;

/**
 * Icon-only approval toggles for the "What was done" modal header (left of the X).
 * Same form, same CSRF value and same handler as the in-row control; the status text
 * lives in a CSS-only tooltip. The hidden `a` return anchor is the modal itself, so
 * the redirect reopens the modal in place instead of closing it.
 */
function modalApprovals(task: ReportTask, ctx: ApprCtx): string {
  const interactive = !!(ctx.token && ctx.csrf && task.id);
  const granted = ctx.approvals[task.id] ?? {};
  const a = anchorId(task.anchor);
  const back = doneModalId(task);
  const toggles = SIDES.map((side) => {
    const who = side === "tpc" ? "TPC" : ctx.clientName;
    const entry = granted[side];
    const icon = side === "tpc" ? TPC_ICON : CLIENT_ICON;
    const tipId = `mtip-${a}-${side}`;
    const when = entry ? formatLaDateTime(entry.at) : "";
    const state = entry ? `Approved by ${escapeHtml(who)}` : interactive ? `Approve (${escapeHtml(who)})` : `Not approved by ${escapeHtml(who)}`;
    const detail = entry ? `${entry.by ? ` &middot; ${escapeHtml(entry.by)}` : ""}${when ? ` &middot; ${escapeHtml(when)}` : ""}` : "";
    const tip = `<span class="tip" role="tooltip" id="${tipId}">${state}${detail}</span>`;
    if (!interactive) {
      return `<div class="ctl"><span class="st${entry ? " on" : ""}" tabindex="0" role="img" aria-label="${state}" aria-describedby="${tipId}">${icon}</span>${tip}</div>`;
    }
    return (
      `<div class="ctl"><form method="post" action="/report/${escapeHtml(ctx.token!)}">` +
      `<input type="hidden" name="op" value="approve"><input type="hidden" name="task" value="${escapeHtml(task.id)}">` +
      `<input type="hidden" name="side" value="${side}"><input type="hidden" name="value" value="${entry ? "0" : "1"}">` +
      `<input type="hidden" name="a" value="${escapeHtml(back)}"><input type="hidden" name="csrf" value="${escapeHtml(ctx.csrf!)}">` +
      `<button type="submit" aria-pressed="${entry ? "true" : "false"}" aria-label="${state}" aria-describedby="${tipId}">${icon}<span class="spin" aria-hidden="true"></span></button></form>${tip}</div>`
    );
  }).join("");
  return `<div class="mappr">${toggles}</div>`;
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
  // Any request with a done writeup or proof opens the two-pane modal (the video is optional).
  const doneLabel = o.doneModal
    ? `<a href="${o.doneFrag || `#${doneModalId(task)}`}" aria-haspopup="dialog">What was done</a>${proofItems(task).length > 0 ? " (see proof)" : ""}`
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
    `<div class="cell"><h3><a href="#${a}">${idBadge(task, num) ? `${idBadge(task, num)} ` : ""}${escapeHtml(rest)}</a></h3></div>` +
    `<div class="cell pillcell">${statusPill(task)}` +
    `${showBar ? `<progress max="100" value="${task.percent}" aria-label="Progress ${task.percent}%"></progress>` : ""}</div>` +
    `${askedCell}${didCell}${datesCell}${blkCell}${approvalCell(task, o.appr)}</li>`
  );
}

export interface RenderOpts {
  proof?: ProofSelection | null;
  ask?: string | null;
  done?: string | null;
  /** Enables the approval toggles: the report's raw URL token and the viewer-bound CSRF value. Absent = read-only. */
  approve?: { token: string; csrf: string } | null;
  /** The signed-in viewer's pinned Forge theme; absent = follow the OS (prefers-color-scheme). */
  theme?: ReportTheme | null;
}

export function renderReportHtml(report: ClientReport, opts: RenderOpts = {}): string {
  const appr: ApprCtx = {
    token: opts.approve?.token ?? null,
    csrf: opts.approve?.csrf ?? null,
    approvals: report.approvals ?? {},
    clientName: report.projectName,
  };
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
  // Requests whose "What was done" transcript has a highlighted passage: links append its mark fragment.
  const doneMarked = new Set<string>();
  for (const g of report.groups) {
    for (const t of g.tasks) {
      const e = t.emailAnchor ? emailByAnchor.get(t.emailAnchor) : undefined;
      if (e && hasDone(t) && hasMark(t, e)) doneMarked.add(t.anchor);
    }
  }
  const doneFrag = (t: ReportTask) => (doneMarked.has(t.anchor) ? `#${markIdFor(t, "dmk")(0)}` : "");
  const markedTasks = new Set<string>();
  let modalBytes = 0;
  for (const g of report.groups) {
    for (const t of g.tasks) {
      const e = t.emailAnchor ? emailByAnchor.get(t.emailAnchor) : undefined;
      if (!e) continue;
      const html = renderModal(t, e, hasDone(t) ? doneFrag(t) : null, opts.ask != null && taskNum(t) === opts.ask && opts.done == null);
      if (modalBytes + html.length > MAX_MODAL_BYTES) continue;
      modalBytes += html.length;
      modals.push(html);
      withModal.add(t.anchor);
      if (hasMark(t, e)) markedTasks.add(t.anchor);
    }
  }
  // "What was done" modals: one per request that has proof videos (small: the iframe src is a short URL).
  const doneModals: string[] = [];
  let transcriptBytes = 0;
  // Requests whose done modal carries the FULL transcript card (the only one that has the dmk- mark id).
  const fullDone = new Set<string>();
  for (const g of report.groups) {
    for (const t of g.tasks) {
      if (!hasDone(t)) continue;
      const e = t.emailAnchor ? emailByAnchor.get(t.emailAnchor) : undefined;
      const href = e ? (withModal.has(t.anchor) ? askHref(t) : `#${anchorId(e.anchor)}`) : null;
      const selected = opts.done != null && taskNum(t) === opts.done;
      // Full transcript in every done modal while the page stays small; past the budget only the
      // server-selected modal (?done=n) carries it and the rest show the highlighted excerpt.
      let card = emailCard(t, e, href, true);
      if (!selected && transcriptBytes + card.length > MAX_DONE_TRANSCRIPT_BYTES) card = emailCard(t, e, href, false);
      else {
        transcriptBytes += card.length;
        fullDone.add(t.anchor);
      }
      doneModals.push(renderDoneModal(t, card, opts.proof ?? null, selected, appr));
    }
  }
  const usesSwarm = report.groups.some((g) => g.tasks.some((t) => proofItems(t).some((it) => itemSource(it) === "agent-swarm")));
  const groups = report.groups
    .map(
      (g, gi) =>
        `<section aria-labelledby="g${gi}"><h2 id="g${gi}">${escapeHtml(g.goalName)}</h2><ul>${g.tasks
          .map((t) => item(t, { emailModal: withModal.has(t.anchor), marked: markedTasks.has(t.anchor), needCol, doneModal: hasDone(t), doneFrag: fullDone.has(t.anchor) ? doneFrag(t) : "", appr }))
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
    `<!DOCTYPE html><html lang="en"${opts.theme ? ` data-theme="${opts.theme}"` : ""}><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="light dark">` +
    // "same-origin" (not "no-referrer"): see headers.ts. "no-referrer" would make
    // the approval form's same-origin POST send Origin: null, which sameOrigin()
    // rejects. The cross-origin proof requests (img/iframe) still carry no referrer
    // under "same-origin", and keep their explicit referrerpolicy="no-referrer".
    `<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="same-origin">` +
    `<title>${escapeHtml(`${report.projectName} - report`)}</title><style>${REPORT_CSS}</style></head>` +
    `<body><!--email_off--><main${needCol ? ' class="has-need"' : ""}><header><div class="brand">${LOGO_SVG}<span>Focus: Forge</span></div>` +
    `<h1>${escapeHtml(report.projectName)}</h1>` +
    `<p class="meta">Report generated ${escapeHtml(generated)}</p>` +
    `<div class="summary"><strong>${report.done} of ${report.total} complete</strong>` +
    `<progress max="${Math.max(report.total, 1)}" value="${report.done}" aria-label="${report.done} of ${report.total} complete"></progress></div></header>` +
    `${usesSwarm ? AS_LOGO_SPRITE : ""}${ask}${groups}${report.groups.length === 0 ? "<p>Nothing to report yet.</p>" : ""}${emails}${modals.join("")}${doneModals.join("")}</main><!--/email_off-->` +
    `<footer>The Portland Company</footer></body></html>`
  );
}
