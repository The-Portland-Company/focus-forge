import { createHash } from "crypto";
import { STATUS_LABEL, type ClientReport, type ReportTask } from "./build";

/**
 * Server-only static HTML built as an escaped string (Next forbids react-dom/server
 * in route handlers). No script, no hydration. Every value goes through escapeHtml.
 */

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function formatReportDate(iso: string | null): string {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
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

/** Escapes text for both element content and double/single-quoted attributes. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ESC[c]);
}

/** Escaped text with safe https links; the only place an <a> is ever emitted. */
function text(value: string): string {
  return linkify(value)
    .map((p) =>
      typeof p === "string"
        ? escapeHtml(p)
        : `<a href="${escapeHtml(p.href)}" rel="noopener noreferrer nofollow" target="_blank">${escapeHtml(p.label)}</a>`,
    )
    .join("");
}

export const REPORT_CSS = `
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:#fff;color:#1a1a1a;font:16px/1.55 system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif}
main{max-width:42rem;margin:0 auto;padding:2rem 1.25rem 1rem}
h1{font-size:1.6rem;line-height:1.25;margin:0 0 .25rem}
h2{font-size:1.05rem;margin:2.25rem 0 .5rem;padding-bottom:.35rem;border-bottom:1px solid #d4d4d4}
.meta{margin:0;color:#525252;font-size:.9rem}
.summary{margin:1rem 0 0;font-size:1.05rem;font-weight:600}
.ask{margin:1.75rem 0 0;padding:.9rem 1rem;border:2px solid #1a1a1a;border-radius:.4rem}
.ask h2{margin:0 0 .5rem;padding:0;border:0}
ul{list-style:none;margin:0;padding:0}
li.task{padding:1rem 0;border-bottom:1px solid #e5e5e5}
li.task:last-child{border-bottom:0}
h3{font-size:1rem;margin:0 0 .25rem}
.badge{display:inline-block;font-size:.8rem;font-weight:600;padding:.05rem .5rem;border:1px solid #1a1a1a;border-radius:99px;margin-right:.5rem}
.s-done .badge{background:#1a1a1a;color:#fff}
.s-waiting .badge{background:#fff3c4;border-color:#7a5b00;color:#4d3900}
dl{margin:.5rem 0 0}
dt{font-size:.75rem;text-transform:uppercase;letter-spacing:.04em;color:#525252;margin-top:.5rem}
dd{margin:0;overflow-wrap:anywhere}
a{color:#0b4fb3;text-decoration:underline}
footer{max-width:42rem;margin:0 auto;padding:1.5rem 1.25rem 2.5rem;color:#525252;font-size:.8rem}
@media print{main{padding-top:0}.ask{break-inside:avoid}li.task{break-inside:avoid}a{color:#000}}
`;

/** CSP style hash for the inline stylesheet, so style-src needs no 'unsafe-inline'. */
export const REPORT_CSS_HASH = `sha256-${createHash("sha256").update(REPORT_CSS, "utf8").digest("base64")}`;

function item(task: ReportTask): string {
  const pct =
    task.percent !== null && task.status !== "done" && task.status !== "todo"
      ? ` (${task.percent}%)`
      : "";
  const asked = formatReportDate(task.askedOn);
  const rows: string[] = [];
  if (task.clientWording) rows.push(`<dt>What you asked</dt><dd><q>${text(task.clientWording)}</q></dd>`);
  if (task.proof) rows.push(`<dt>What was done</dt><dd>${text(task.proof)}</dd>`);
  if (task.blocker) rows.push(`<dt>Needs your answer</dt><dd>${text(task.blocker)}</dd>`);
  return (
    `<li class="task s-${task.status}"><h3>${escapeHtml(task.title)}</h3>` +
    `<p class="meta"><span class="badge">${escapeHtml(STATUS_LABEL[task.status])}${pct}</span>` +
    `${asked ? `<span>Asked ${escapeHtml(asked)}</span>` : ""}</p>` +
    `<dl>${rows.join("")}</dl></li>`
  );
}

export function renderReportHtml(report: ClientReport): string {
  const generated = formatReportDate(report.generatedOn);
  const ask =
    report.needsAnswer.length > 0
      ? `<section class="ask" aria-labelledby="needs-answer"><h2 id="needs-answer">Needs your answer</h2><ul>` +
        report.needsAnswer
          .map((t) => `<li><strong>${escapeHtml(t.title)}</strong><br>${text(t.blocker ?? "")}</li>`)
          .join("") +
        `</ul></section>`
      : "";
  const groups = report.groups
    .map(
      (g, gi) =>
        `<section aria-labelledby="g${gi}"><h2 id="g${gi}">${escapeHtml(g.goalName)}</h2><ul>${g.tasks
          .map(item)
          .join("")}</ul></section>`,
    )
    .join("");
  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer">` +
    `<title>${escapeHtml(`${report.projectName} - report`)}</title><style>${REPORT_CSS}</style></head>` +
    `<body><main><header><h1>${escapeHtml(report.projectName)}</h1>` +
    `<p class="meta">Report generated ${escapeHtml(generated)}</p>` +
    `<p class="summary">${report.done} of ${report.total} complete</p></header>` +
    `${ask}${groups}${report.groups.length === 0 ? "<p>Nothing to report yet.</p>" : ""}</main>` +
    `<footer>The Portland Company</footer></body></html>`
  );
}
