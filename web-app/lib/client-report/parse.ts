/**
 * Tolerant parser for the labelled plain-text lines that agents write into a
 * task description for the Client Report, e.g.
 *
 *   REQUEST #6 (Ricky, 2026-12-12)
 *   Client wording: "Need to add option to cancel subscription"
 *   Source email: https://mail.google.com/...      <- never shown
 *   STATUS: Done, re-verified. 100%.
 *   PROOF: One combined control in Settings.
 *   BLOCKER: none
 *
 * DEFAULT-DENY: only the labels below are ever read. Every other line
 * (internal notes, source links, model names, anything unlabelled) is dropped
 * and can never reach the public page.
 */

export interface ParsedRequest {
  /** True when a REQUEST or Client wording line was found (task is client-facing). */
  isClientRequest: boolean;
  requestNumber: number | null;
  /** ISO date (yyyy-mm-dd) from the REQUEST line, if present. */
  askedOn: string | null;
  clientWording: string | null;
  /** 0-100 from the STATUS line, if present. */
  percent: number | null;
  /** True when a STATUS line exists. */
  hasStatus: boolean;
  proof: string | null;
  /** Null when the blocker line is absent or says none. */
  blocker: string | null;
}

const MAX_FIELD = 800;
const NONE_VALUES = new Set(["", "none", "n/a", "na", "no", "nil", "-", "--", "—", "null"]);

function clean(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_FIELD);
}

function stripQuotes(value: string): string {
  const v = value.trim();
  const pairs: Array<[string, string]> = [
    ['"', '"'],
    ["“", "”"],
    ["'", "'"],
  ];
  for (const [open, close] of pairs) {
    if (v.length >= 2 && v.startsWith(open) && v.endsWith(close)) {
      return v.slice(open.length, v.length - close.length).trim();
    }
  }
  return v;
}

function isRealDate(iso: string): boolean {
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

export function parseTaskDescription(description: string | null | undefined): ParsedRequest {
  const out: ParsedRequest = {
    isClientRequest: false,
    requestNumber: null,
    askedOn: null,
    clientWording: null,
    percent: null,
    hasStatus: false,
    proof: null,
    blocker: null,
  };
  if (!description || typeof description !== "string") return out;

  let sawRequestLine = false;
  const lines = description.slice(0, 20000).split(/\r\n|\r|\n/);
  for (const raw of lines) {
    // Tolerate bullets / markdown emphasis before the label.
    const line = raw
      .replace(/\*\*/g, "")
      .replace(/^[\s>*\-•]+/, "")
      .trim();
    if (!line) continue;

    // "REQUEST #6 (Ricky, 2026-12-12)" - must be REQUEST followed by a number
    // or a parenthesis, so prose like "Requested by ..." never matches.
    const req = /^request\s*(?:#\s*(\d+)|(\d+)|(?=\())(.*)$/i.exec(line);
    if (req && !sawRequestLine) {
      sawRequestLine = true;
      out.isClientRequest = true;
      const n = req[1] ?? req[2];
      if (n) out.requestNumber = Number(n);
      const date = /\b(\d{4}-\d{2}-\d{2})\b/.exec(req[3] ?? "");
      if (date && isRealDate(date[1])) out.askedOn = date[1];
      continue;
    }

    const m = /^(client wording|status|proof|blocker)\s*[:–—-]\s*(.*)$/i.exec(line);
    if (!m) continue;
    const label = m[1].toLowerCase();
    const value = m[2];

    if (label === "client wording") {
      if (out.clientWording === null) {
        const w = clean(stripQuotes(value));
        if (w) {
          out.clientWording = w;
          out.isClientRequest = true;
        }
      }
    } else if (label === "status") {
      if (!out.hasStatus) {
        out.hasStatus = true;
        const pct = /(\d{1,3})\s*%/.exec(value);
        if (pct) out.percent = Math.min(100, Number(pct[1]));
      }
    } else if (label === "proof") {
      if (out.proof === null) {
        const p = clean(value);
        if (p) out.proof = p;
      }
    } else if (label === "blocker") {
      if (out.blocker === null) {
        const b = clean(value);
        if (!NONE_VALUES.has(b.toLowerCase().replace(/[.\s]+$/, ""))) out.blocker = b;
      }
    }
  }
  return out;
}
