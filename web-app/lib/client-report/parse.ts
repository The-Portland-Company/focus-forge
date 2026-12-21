import { isIsoDay } from "./dates";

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
 * following lines indented by a tab or 2+ spaces, until the next label or a
 * blank line. A flush-left unlabelled line directly under a label is an
 * internal note and ends the value. Quotes carry no meaning here.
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
  /** The root cause: a `Cause:` line (its own labelled line, or a line inside the proof text). */
  cause: string | null;
  /** Null when the blocker line is absent or says none. */
  blocker: string | null;
  /** Forge email thread explicitly referenced by a labelled line, if any. */
  threadId: string | null;
  /** Optional `Created:` / `Completed:` overrides (strict ISO day), else null. */
  createdOn: string | null;
  completedOn: string | null;
}

const MAX_FIELD = 2000;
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


/** "#7 Disconnect Stripe" -> 7 (leading number only). */
export function taskNumberFromTitle(title: string | null | undefined): number | null {
  const m = /^\s*#\s*(\d{1,6})\b/.exec(title ?? "");
  return m ? Number(m[1]) : null;
}

type Key = "created" | "completed" | "client wording" | "status" | "proof" | "cause" | "blocker" | "source email" | "source" | "forge thread" | "thread";

const KNOWN = /^(created|completed|client wording|status|proof|cause|blocker|source email|source|forge thread|thread)\s*[:–—-]\s*(.*)$/i;
// Any other "Some label: value" line ends the previous value and is itself ignored.
const ANY_LABEL = /^[A-Za-z][A-Za-z0-9 /&'()#.-]{0,40}:(\s|$)/;

/**
 * Separates a "Cause: ..." line (and its unlabelled continuation lines) from a multi-line
 * proof text. `rest` is the proof without it; `cause` is null when there is no such line.
 */
export function splitCause(proof: string | null | undefined): { cause: string | null; rest: string } {
  const lines = (proof ?? "").split("\n");
  const start = lines.findIndex((l) => /^\s*cause\s*[:–—-]/i.test(l));
  if (start < 0) return { cause: null, rest: (proof ?? "").trim() };
  let end = start + 1;
  while (end < lines.length && lines[end].trim() && !ANY_LABEL.test(lines[end].trim())) end++;
  const cause = [lines[start].replace(/^\s*cause\s*[:–—-]\s*/i, ""), ...lines.slice(start + 1, end)].join("\n").trim();
  const rest = [...lines.slice(0, start), ...lines.slice(end)].join("\n").trim();
  return { cause: cause || null, rest };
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
    cause: null,
    blocker: null,
    threadId: null,
    createdOn: null,
    completedOn: null,
  };
  if (!description || typeof description !== "string") return out;

  const values = new Map<Key, string[]>();
  let current: string[] | null = null;
  let sawRequestLine = false;

  const lines = description.slice(0, 40000).replace(/\r\n?/g, "\n").split("\n");
  for (const raw of lines) {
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
        if (date && isIsoDay(date[1])) out.askedOn = date[1];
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
      }
      continue;
    }
    if (ANY_LABEL.test(line)) {
      current = null;
      continue;
    }
    // Default-deny: an unlabelled line continues a value ONLY when indented by
    // a tab or 2+ spaces. Quotes are ordinary characters; flush-left lines are
    // internal notes and end the value.
    if (current && /^(\t| {2,})\S/.test(raw)) current.push(raw.trim());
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

  // Overrides: exactly one ISO day (a trailing period is tolerated); junk is ignored.
  const isoOverride = (k: Key): string | null => {
    const v = get(k)?.replace(/\.$/, "").trim();
    return v && isIsoDay(v) ? v : null;
  };
  out.createdOn = isoOverride("created");
  out.completedOn = isoOverride("completed");

  const status = get("status");
  if (status !== null) {
    out.hasStatus = true;
    const pct = /(\d{1,3})\s*%/.exec(status);
    if (pct) out.percent = Math.min(100, Number(pct[1]));
  }

  const proof = get("proof");
  if (proof) out.proof = proof;
  // Cause: its own labelled line, else a "Cause:" line inside the proof text.
  const ownCause = get("cause");
  out.cause = ownCause || (proof ? splitCause(proof).cause : null);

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

export const MAX_SOURCE_TEXT = 20000;

/**
 * Interim path for notes that live in an email attachment Forge has not
 * extracted: an owner-written block in a goal (or task) description,
 *
 *   Source text: 12.12.26 Notes.docx
 *     - First bullet the client wrote
 *     - Second bullet
 *
 * The text after the colon is an optional title; the indented lines (tab or 2+
 * spaces; blank lines inside the block are allowed when more indented lines
 * follow) are the content. Flush-left lines end the block. Only this labelled
 * block is read; nothing else in the description is.
 */
export function parseSourceText(description: string | null | undefined): { title: string | null; text: string } | null {
  if (!description || typeof description !== "string") return null;
  const lines = description.slice(0, 80000).replace(/\r\n?/g, "\n").split("\n");
  const head = lines.findIndex((l) => /^[\s>*\-•]*(?:\*\*)?source text(?:\*\*)?\s*:/i.test(l));
  if (head < 0) return null;
  const title = lines[head].replace(/^[\s>*\-•]*(?:\*\*)?source text(?:\*\*)?\s*:/i, "").replace(/\*\*/g, "").trim();
  const body: string[] = [];
  for (let i = head + 1; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) {
      // A blank line continues the block only if an indented line follows.
      const next = lines.slice(i + 1).find((l) => l.trim());
      if (next !== undefined && /^(\t| {2,})\S/.test(next)) body.push("");
      else break;
      continue;
    }
    if (!/^(\t| {2,})\S/.test(raw)) break;
    body.push(raw.replace(/^(?:\t| {2})/, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trimEnd());
  }
  // Remove the common indent.
  const indents = body.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)![0].length);
  const cut = indents.length ? Math.min(...indents) : 0;
  const text = body.map((l) => l.slice(cut)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) return null;
  return { title: title ? title.slice(0, 120) : null, text: text.slice(0, MAX_SOURCE_TEXT) };
}
