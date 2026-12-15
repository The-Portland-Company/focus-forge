/**
 * Tolerant parser for the labelled plain-text lines that agents write into a
 * task (or goal) description for the Client Report, e.g.
 *
 *   REQUEST #6 (Ricky, 2026-12-12)
 *   Client wording: "Need to add option to cancel subscription"
 *   Source email: https://mail.google.com/... (Forge thread d9a6205a-...)
 *   STATUS: Done, re-verified. 100%.
 *   PROOF: One combined control in Settings.
 *     A second line of proof.
 *   BLOCKER: none
 *
 * DEFAULT-DENY: only the labels below are ever read. Every other line
 * (internal notes, source links, model names, anything unlabelled) is dropped
 * and can never reach the public page. A recognised label's value continues on
 * INDENTED following lines, or on any lines while a quote it opened is still
 * open, until the next label or a blank line. A flush-left unlabelled line
 * directly under a label is an internal note and ends the value.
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
  /** Forge email thread explicitly referenced by a labelled line, if any. */
  threadId: string | null;
}

const MAX_FIELD = 2000;
const MAX_QUOTE_LINES = 12;
const NONE_VALUES = new Set(["", "none", "n/a", "na", "no", "nil", "-", "--", "—", "null"]);
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** Collapses spaces per line but keeps line breaks. */
function cleanMultiline(lines: string[]): string {
  return lines
    .map((l) => l.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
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

/** "#7 Disconnect Stripe" -> 7 (leading number only). */
export function taskNumberFromTitle(title: string | null | undefined): number | null {
  const m = /^\s*#\s*(\d{1,6})\b/.exec(title ?? "");
  return m ? Number(m[1]) : null;
}

type Key = "client wording" | "status" | "proof" | "blocker" | "source email" | "source" | "forge thread" | "thread";

const KNOWN = /^(client wording|status|proof|blocker|source email|source|forge thread|thread)\s*[:–—-]\s*(.*)$/i;
// Any other "Some label: value" line ends the previous value and is itself ignored.
const ANY_LABEL = /^[A-Za-z][A-Za-z0-9 /&'()#.-]{0,40}:(\s|$)/;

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
    threadId: null,
  };
  if (!description || typeof description !== "string") return out;

  const values = new Map<Key, string[]>();
  let current: string[] | null = null;
  // Set while a value that opened with a quote has not yet closed it.
  let quoteClose: string | null = null;
  let sawRequestLine = false;

  const lines = description.slice(0, 40000).split(/\r\n|\r|\n/);
  for (const raw of lines) {
    if (quoteClose && current) {
      // Inside an open quoted value. It ends at the first blank line or the
      // next label, and may span at most MAX_QUOTE_LINES lines; a quote that
      // never closes within the cap keeps only its first line.
      const rt = raw.trim();
      const cleaned = rt.replace(/\*\*/g, "").replace(/^[\s>*\u2022-]+/, "");
      if (!rt || KNOWN.test(cleaned) || /^request\s*(#|\d|\()/i.test(cleaned)) {
        quoteClose = null;
        current = null;
        // fall through: a label line is processed normally below
      } else {
        current.push(rt);
        if (rt.endsWith(quoteClose)) quoteClose = null;
        else if (current.length > MAX_QUOTE_LINES) {
          current.length = 1;
          quoteClose = null;
          current = null;
        }
        continue;
      }
    }
    const line = raw
      .replace(/\*\*/g, "")
      .replace(/^[\s>*\-•]+/, "")
      .trim();
    if (!line) {
      current = null; // a blank line ends the value (default-deny for trailing notes)
      continue;
    }

    // "REQUEST #6 (Ricky, 2026-12-12)": REQUEST then a number or "(".
    const req = /^request\s*(?:#\s*(\d+)|(\d+)|(?=\())(.*)$/i.exec(line);
    if (req) {
      current = null;
      if (!sawRequestLine) {
        sawRequestLine = true;
        out.isClientRequest = true;
        const n = req[1] ?? req[2];
        if (n) out.requestNumber = Number(n);
        const date = /\b(\d{4}-\d{2}-\d{2})\b/.exec(req[3] ?? "");
        if (date && isRealDate(date[1])) out.askedOn = date[1];
      }
      continue;
    }

    const m = KNOWN.exec(line);
    if (m) {
      const key = m[1].toLowerCase() as Key;
      if (values.has(key)) {
        current = null; // first occurrence wins
      } else {
        current = [m[2]];
        values.set(key, current);
        const v = m[2].trim();
        const close = v.startsWith('"') ? '"' : v.startsWith("\u201c") ? "\u201d" : null;
        quoteClose = close && !(v.length > 1 && v.endsWith(close)) ? close : null;
      }
      continue;
    }
    if (ANY_LABEL.test(line)) {
      current = null;
      continue;
    }
    // Default-deny: an unlabelled line continues a value ONLY when indented
    // (or inside an open quote, above). Flush-left lines are internal notes.
    if (current && /^[ \t]+\S/.test(raw)) current.push(raw.trim());
    else current = null;
  }

  const get = (k: Key) => (values.has(k) ? cleanMultiline(values.get(k)!) : null);

  const wording = get("client wording");
  if (wording !== null) {
    const w = stripQuotes(wording);
    if (w) {
      out.clientWording = w;
      out.isClientRequest = true;
    }
  }

  const status = get("status");
  if (status !== null) {
    out.hasStatus = true;
    const pct = /(\d{1,3})\s*%/.exec(status);
    if (pct) out.percent = Math.min(100, Number(pct[1]));
  }

  const proof = get("proof");
  if (proof) out.proof = proof;

  const blocker = get("blocker");
  if (blocker && !NONE_VALUES.has(blocker.toLowerCase().replace(/[.\s]+$/, ""))) out.blocker = blocker;

  // Thread reference: only from a labelled line. "Forge thread <uuid>" inside a
  // Source line, or a Forge thread / Thread line holding the id.
  for (const k of ["source email", "source"] as Key[]) {
    const v = get(k);
    const t = v ? new RegExp(`forge thread\\s*:?\\s*(${UUID})`, "i").exec(v) : null;
    if (t && !out.threadId) out.threadId = t[1].toLowerCase();
  }
  for (const k of ["forge thread", "thread"] as Key[]) {
    const v = get(k);
    const t = v ? new RegExp(`(${UUID})`, "i").exec(v) : null;
    if (t && !out.threadId) out.threadId = t[1].toLowerCase();
  }
  return out;
}

/** Goal descriptions only contribute a thread reference, nothing else. */
export function parseGoalThreadId(description: string | null | undefined): string | null {
  return parseTaskDescription(description).threadId;
}
