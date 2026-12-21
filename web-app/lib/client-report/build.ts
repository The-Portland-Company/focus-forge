import { createHash } from "crypto";
import { getProjectOrgIds, getProjectOrgIdsMap } from "@/lib/db/project-orgs";
import { laDay } from "./dates";
import { parseProofVideos, parseProofExtras, type ProofVideo, type ProofExtra } from "./proof";
import { parseSourceText, parseGoalThreadId, parseTaskDescription, taskNumberFromTitle } from "./parse";

export type ReportStatus = "done" | "in_progress" | "waiting" | "todo";

export const STATUS_LABEL: Record<ReportStatus, string> = {
  done: "Done",
  in_progress: "In progress",
  waiting: "Waiting on you",
  todo: "To do",
};

/** The ONLY task fields that ever reach the public page. No internal ids, emails, assignees. */
export interface ReportTask {
  /** The task's database id: the stable key for approvals. Shown only as a short badge (first 8 characters). */
  id: string;
  /** Stable in-page anchor id, e.g. "task-7". */
  anchor: string;
  title: string;
  status: ReportStatus;
  percent: number | null;
  /** ISO days (America/Los_Angeles): requested, created, completed (null = show a dash). */
  requestedOn: string | null;
  createdOn: string | null;
  completedOn: string | null;
  /** Exact timestamps behind the days above (null when a labelled day override won, or there is none). */
  requestedAt?: string | null;
  createdAt?: string | null;
  completedAt?: string | null;
  clientWording: string | null;
  proof: string | null;
  /** Root cause line, shown as a badge under the email card in the done modal. */
  cause?: string | null;
  blocker: string | null;
  /** Anchor of the source email section this request links to, if any. */
  emailAnchor: string | null;
  /** Snap Shoot Share proof videos (validated, allow-listed host only). */
  videos: ProofVideo[];
  /** Proof images and Agent Swarm run links (validated, allow-listed hosts only). */
  extras: ProofExtra[];
}

export interface ReportGroup {
  goalName: string;
  tasks: ReportTask[];
}

export interface ReportEmail {
  anchor: string;
  subject: string;
  /** ISO date (yyyy-mm-dd). */
  date: string | null;
  /** Display name only, never an address. */
  sender: string;
  /** The client's message text (first section). */
  body: string;
  /** Message body, then each text-bearing attachment / attached-notes block, in order. */
  sections: EmailSection[];
  /** Attachments of this message that are listed by filename only (not shown). */
  listedAttachments: string[];
  /** The thread's mailbox is a Gmail account (so the card may say Gmail). */
  gmail: boolean;
  tasks: Array<{ anchor: string; title: string }>;
}

export interface EmailSection {
  kind: "body" | "attachment" | "notes";
  /** Filename or notes title; null for the message body. */
  heading: string | null;
  text: string;
}

/** Whitelisted attachment facts for one message. Never bytes, urls, ids or cids. */
export interface EmailAttachmentInput {
  filename: string | null;
  contentType: string | null;
  size: number;
  /** Plain text extracted at ingestion, when Forge has it. */
  text?: string | null;
}

export type ApprovalSide = "tpc" | "client";
export interface ApprovalEntry {
  /** Who approved (name, else email). Empty on public links, which never show identities. */
  by: string;
  /** ISO timestamp. */
  at: string;
}
/** Granted approvals only, keyed by task id. */
export type ReportApprovals = Record<string, Partial<Record<ApprovalSide, ApprovalEntry>>>;

export interface ClientReport {
  /** Granted approvals by task id (absent = none). */
  approvals?: ReportApprovals;
  projectName: string;
  generatedOn: string; // ISO date
  total: number;
  done: number;
  needsAnswer: ReportTask[];
  groups: ReportGroup[];
  emails: ReportEmail[];
}

export interface RawGoal {
  id: string;
  name: string | null;
  description?: string | null;
}
export interface RawTask {
  id?: string | null;
  name: string | null;
  description: string | null;
  completed: boolean | null;
  created_at?: string | null;
  completed_at?: string | null;
  goal_id: string | null;
  parent_id: string | null;
}

/** An INBOUND message of a thread explicitly referenced by this project's goals/tasks. */
export interface EmailSourceMessage {
  id: string;
  threadId: string;
  subject: string | null;
  body: string | null;
  /** Only used when `body` is empty (HTML-only mail). */
  bodyHtml?: string | null;
  at: string | null; // ISO timestamp
  sender: string | null;
  attachments?: EmailAttachmentInput[];
  /** Mailbox provider of the thread ("gmail", "imap_smtp", "microsoft"); only "gmail" is ever shown. */
  provider?: string | null;
}

const MAX_TITLE = 200;
const OTHER_GROUP = "Other requests";

function title(value: string | null): string {
  return (value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
}

const EMAIL_RE = /[A-Z0-9._%+'-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const ATTRIBUTION_RE = /^on\b.{0,200}\bwrote:?\s*$/i;
const FORWARD_RE =
  /^(-{2,}\s*)?(begin forwarded message|forwarded message|original message)(\s*-{2,})?\s*:?\s*$/i;
const SIGNOFF_RE =
  /^(thanks|thank you|thanks again|many thanks|regards|best|best regards|kind regards|warm regards|sincerely|cheers|respectfully|talk soon|sent from my .{1,40}|get outlook for .{1,20})\s*[,.!]?$/i;
const STREET_RE =
  /^\s*\d{1,6}\s+[A-Za-z0-9 .'#-]{2,40}\s(street|st|avenue|ave|road|rd|boulevard|blvd|drive|dr|lane|ln|way|court|ct|suite|ste|highway|hwy|place|pl)\b/i;
const PO_BOX_RE = /^\s*(p\.?\s?o\.?\s*box|post office box)\s*#?\s*\d+/i;
const CITY_STATE_ZIP_RE = /,\s*[A-Z]{2}\s+\d{5}(-\d{4})?\b/;
const PHONE_RE = /\+?\(?\d[\d\s().-]{8,}\d/g;

export const MAX_EMAIL_BODY = 20000;
export const MAX_EMAILS = 50;
const MAX_RAW_BODY = 200000;
export const MAX_ATTACHMENT_TEXT = 40000;
export const MAX_EMAIL_TOTAL = 120000;
export const MAX_ATTACHMENTS = 20;

/** Plain attachment/notes text: control characters out; public links also lose addresses and phone numbers. */
export function scrubPlainText(raw: string | null | undefined, scrub: boolean): string {
  const lines = String(raw ?? "")
    .slice(0, MAX_RAW_BODY)
    .split(/\r\n|\r|\n/)
    .map((l) => l.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ""))
    .filter((l) => !scrub || !(PO_BOX_RE.test(l.trim()) || STREET_RE.test(l.trim()) || CITY_STATE_ZIP_RE.test(l)));
  let out = lines.join("\n");
  if (scrub) {
    out = out
      .replace(EMAIL_RE, "[email hidden]")
      .replace(PHONE_RE, (m) => (m.replace(/\D/g, "").length >= 10 ? "[phone hidden]" : m));
  }
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "\u2019", lsquo: "\u2018",
  rdquo: "\u201d", ldquo: "\u201c", ndash: "\u2013", mdash: "\u2014", hellip: "\u2026",
};

/** HTML-only mail to plain text: drop quoted blocks/scripts/styles, tags, then decode entities once. */
export function htmlToText(html: string | null | undefined): string {
  let h = String(html ?? "").slice(0, MAX_RAW_BODY);
  h = h
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<blockquote\b[\s\S]*?<\/blockquote\s*>/gi, "")
    .replace(/<div[^>]*class=["'][^"']*gmail_quote[\s\S]*$/i, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|table|ul|ol)\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "");
  return h
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return code > 31 && code < 0x10ffff && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : " ";
      }
      return NAMED_ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t]+\n/g, "\n");
}

/**
 * Reduces a stored email body to what the client wrote in THIS message as
 * plain text: quoted history, attribution/forward lines, signatures, phone
 * numbers, street addresses and every email address are removed. The output is
 * still untrusted text; callers escape it. Never truncates: the caller omits a
 * message that is too long rather than rendering part of it.
 */
export function sanitizeEmailBody(
  raw: string | null | undefined,
  opts: { scrub?: boolean } = {},
): string {
  // scrub=true (public links): also drop signatures, addresses, phone numbers and
  // email addresses. scrub=false (sign-in gated links): the client's
  // whole message is kept, sign-off included. Either way quoted reply history,
  // forwards and attribution lines end the message, and headers/attachments are
  // never selected at all.
  const scrub = opts.scrub !== false;
  const lines = String(raw ?? "").slice(0, MAX_RAW_BODY).split(/\r\n|\r|\n/);
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    const two = `${t} ${(lines[i + 1] ?? "").trim()}`;
    if (
      ATTRIBUTION_RE.test(t) ||
      (/^on\b/i.test(t) && ATTRIBUTION_RE.test(two)) ||
      FORWARD_RE.test(t) ||
      /^_{5,}$/.test(t) ||
      (scrub && t === "--") ||
      (/^from:\s.*$/i.test(t) && /^(sent|date|to|subject):/i.test((lines[i + 1] ?? "").trim()))
    ) {
      break; // everything after is quoted history, a forward, or a signature
    }
    if (scrub && SIGNOFF_RE.test(t)) {
      // A standalone sign-off followed by a short tail is a signature block.
      const tail = lines.slice(i + 1).filter((l) => l.trim()).length;
      if (tail <= 6) break;
      // Longer tail: drop the sign-off and the contiguous name/title/company
      // lines right after it, keep the rest.
      let j = i + 1;
      while (j < lines.length && j <= i + 4 && lines[j].trim()) j++;
      i = j - 1;
      continue;
    }
    if (t.startsWith(">")) continue;
    if (scrub && (PO_BOX_RE.test(t) || STREET_RE.test(t) || CITY_STATE_ZIP_RE.test(t))) continue;
    kept.push(line.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ""));
  }
  const joined = kept.join("\n");
  const scrubbed = scrub
    ? joined
        .replace(EMAIL_RE, "[email hidden]")
        .replace(PHONE_RE, (m) => (m.replace(/\D/g, "").length >= 10 ? "[phone hidden]" : m))
    : joined;
  return scrubbed.replace(/\n{3,}/g, "\n\n").trim();
}

function scrubLine(value: string | null | undefined, max: number, scrub = true): string {
  const v = String(value ?? "");
  return title(scrub ? v.replace(EMAIL_RE, "[email hidden]") : v).slice(0, max);
}

/** Picks the message a request refers to: same day as asked, else latest before, else earliest. */
export function pickMessage(messages: EmailSourceMessage[], askedOn: string | null): EmailSourceMessage | null {
  if (messages.length === 0) return null;
  const sorted = [...messages].sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
  if (!askedOn) return sorted[0];
  const day = (m: EmailSourceMessage) => laDay(m.at) ?? "";
  const same = sorted.find((m) => day(m) === askedOn);
  if (same) return same;
  const before = sorted.filter((m) => day(m) !== "" && day(m) <= askedOn);
  return before.length ? before[before.length - 1] : sorted[0];
}

/** Pure: raw rows in (already ordered), whitelisted report out. */
const normLine = (l: string): string => l.trim().replace(/\s+/g, " ").toLowerCase();

function addLines(seen: Set<string>, text: string): void {
  for (const l of text.split("\n")) {
    const n = normLine(l);
    if (n) seen.add(n);
  }
}

/**
 * Drops lines already seen earlier in the same email (whitespace/case
 * insensitive), keeps first occurrences in place, collapses blank runs left
 * behind and trims the ends. Records the kept lines in `seen`.
 */
function dedupeLines(text: string, seen: Set<string>): string {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const n = normLine(line);
    if (n) {
      if (seen.has(n)) continue;
      seen.add(n);
      out.push(line);
    } else if (out.length > 0 && out[out.length - 1].trim() !== "") {
      out.push("");
    }
  }
  while (out.length > 0 && out[out.length - 1].trim() === "") out.pop();
  return out.join("\n");
}

export function buildReport(input: {
  projectName: string | null;
  goals: RawGoal[];
  tasks: RawTask[];
  /** Inbound messages keyed by thread id, already restricted to referenced threads. */
  emailMessages?: EmailSourceMessage[];
  now?: Date;
  /** Default true. Only false for sign-in gated links (full client message). */
  scrub?: boolean;
}): ClientReport {
  const now = input.now ?? new Date();
  const scrub = input.scrub !== false;
  const goalName = new Map<string, string>();
  const goalThread = new Map<string, string>();
  const goalOrder: string[] = [];
  for (const g of input.goals) {
    goalName.set(g.id, title(g.name) || "Untitled");
    const t = parseGoalThreadId(g.description);
    if (t) goalThread.set(g.id, t);
    goalOrder.push(g.id);
  }

  // Interim "Source text:" blocks, one per goal and per task. A block only ever
  // attaches to emails that the tasks of its own goal (or the task itself) point
  // at, never to another goal's email on the same thread.
  const sourceBlocks = new Map<string, { title: string | null; text: string }>();
  for (const g of input.goals) {
    const st = goalThread.has(g.id) ? parseSourceText(g.description) : null;
    if (st) sourceBlocks.set(`g:${g.id}`, st);
  }
  input.tasks.forEach((t, index) => {
    if (t.parent_id) return;
    const parsed = parseTaskDescription(t.description);
    if (!parsed.isClientRequest) return;
    const th = parsed.threadId ?? (t.goal_id ? goalThread.get(t.goal_id) ?? null : null);
    const st = th ? parseSourceText(t.description) : null;
    if (st) sourceBlocks.set(`t:${index}`, st);
  });

  const messagesByThread = new Map<string, EmailSourceMessage[]>();
  for (const m of input.emailMessages ?? []) {
    const list = messagesByThread.get(m.threadId) ?? [];
    list.push(m);
    messagesByThread.set(m.threadId, list);
  }

  // Sanitize each message once. A message whose text is too long is omitted
  // whole (null) rather than rendered partially.
  const bodyCache = new Map<string, string | null>();
  const bodyOf = (m: EmailSourceMessage): string | null => {
    if (bodyCache.has(m.id)) return bodyCache.get(m.id)!;
    const rawText = m.body && m.body.trim() ? m.body : htmlToText(m.bodyHtml);
    const clean = sanitizeEmailBody(rawText, { scrub });
    const out = clean.length > MAX_EMAIL_BODY ? null : clean;
    bodyCache.set(m.id, out);
    return out;
  };

  const usedAnchors = new Set<string>();
  const emailUse = new Map<string, { msg: EmailSourceMessage; anchor: string; tasks: ReportEmail["tasks"]; blocks: Set<string> }>();
  const byGoal = new Map<string, Array<{ task: ReportTask; number: number | null; index: number }>>();

  input.tasks.forEach((t, index) => {
    if (t.parent_id) return; // top-level requests only
    const parsed = parseTaskDescription(t.description);
    if (!parsed.isClientRequest) return; // default-deny: unlabelled tasks are not shown
    const name = title(t.name);
    if (!name) return;

    const number = taskNumberFromTitle(name) ?? parsed.requestNumber;
    let anchor = number !== null ? `task-${number}` : `task-x${index + 1}`;
    for (let n = 2; usedAnchors.has(anchor); n++) anchor = `${number !== null ? `task-${number}` : `task-x${index + 1}`}-${n}`;
    usedAnchors.add(anchor);

    let status: ReportStatus;
    if (t.completed) status = "done";
    else if (parsed.blocker) status = "waiting";
    else if (parsed.hasStatus || (parsed.percent ?? 0) > 0) status = "in_progress";
    else status = "todo";

    // Thread reference: the task's own labelled line, else its goal's.
    const threadId = parsed.threadId ?? (t.goal_id ? goalThread.get(t.goal_id) ?? null : null);
    let emailAnchor: string | null = null;
    const picked = threadId ? pickMessage(messagesByThread.get(threadId) ?? [], parsed.askedOn) : null;
    const msg = picked && bodyOf(picked) !== null ? picked : null;
    if (msg) {
      let use = emailUse.get(msg.id);
      if (!use) {
        const hash = createHash("sha256").update(msg.id).digest("hex").slice(0, 8);
        use = { msg, anchor: `email-${hash}`, tasks: [], blocks: new Set() };
        emailUse.set(msg.id, use);
      }
      emailAnchor = use.anchor;
    }

    const task: ReportTask = {
      id: typeof t.id === "string" ? t.id : "",
      anchor,
      title: name,
      status,
      percent: status === "in_progress" || status === "waiting" ? parsed.percent : null,
      // Requested: the labelled request date, else the linked email's day.
      requestedOn: parsed.askedOn ?? (msg ? laDay(msg.at) : null),
      // Created / Completed: labelled overrides win over Forge timestamps
      // (tasks are sometimes logged after the work was done). Not done = dash.
      createdOn: parsed.createdOn ?? laDay(t.created_at),
      completedOn: t.completed ? parsed.completedOn ?? laDay(t.completed_at) : null,
      requestedAt: !parsed.askedOn || laDay(msg?.at) === parsed.askedOn ? msg?.at ?? null : null,
      createdAt: !parsed.createdOn || laDay(t.created_at) === parsed.createdOn ? t.created_at ?? null : null,
      completedAt: t.completed && (!parsed.completedOn || laDay(t.completed_at) === parsed.completedOn) ? t.completed_at ?? null : null,
      clientWording: parsed.clientWording,
      proof: parsed.proof,
      cause: parsed.cause,
      // A completed task never asks the client anything.
      blocker: t.completed ? null : parsed.blocker,
      emailAnchor,
      videos: parseProofVideos(t.description),
      extras: parseProofExtras(t.description),
    };
    if (msg) {
      const use = emailUse.get(msg.id)!;
      use.tasks.push({ anchor, title: name });
      // A goal's block only goes on its own thread's emails; a task's block on the task's thread.
      if (t.goal_id && sourceBlocks.has(`g:${t.goal_id}`) && goalThread.get(t.goal_id) === msg.threadId) use.blocks.add(`g:${t.goal_id}`);
      if (sourceBlocks.has(`t:${index}`) && threadId === msg.threadId) use.blocks.add(`t:${index}`);
    }

    // Unknown goal ids (deleted goal) fall into "Other requests".
    const key = t.goal_id && goalName.has(t.goal_id) ? t.goal_id : "";
    const list = byGoal.get(key) ?? [];
    list.push({ task, number, index });
    byGoal.set(key, list);
  });

  const ordered = (key: string): ReportTask[] =>
    (byGoal.get(key) ?? [])
      .sort((a, b) => {
        if (a.number !== null && b.number !== null) return a.number - b.number || a.index - b.index;
        if (a.number !== null) return -1;
        if (b.number !== null) return 1;
        return a.index - b.index;
      })
      .map((x) => x.task);

  const groups: ReportGroup[] = [];
  for (const id of goalOrder) {
    const tasks = ordered(id);
    if (tasks.length) groups.push({ goalName: goalName.get(id)!, tasks });
  }
  const other = ordered("");
  if (other.length) groups.push({ goalName: OTHER_GROUP, tasks: other });

  // Deterministic cap: oldest emails kept (date, then anchor), the rest are
  // omitted whole and their requests simply carry no email link.
  const sortedUse = [...emailUse.values()].sort(
    (a, b) => (a.msg.at ?? "").localeCompare(b.msg.at ?? "") || a.anchor.localeCompare(b.anchor),
  );
  const dropped = new Set(sortedUse.slice(MAX_EMAILS).map((u) => u.anchor));
  if (dropped.size > 0) {
    for (const list of byGoal.values()) for (const x of list) if (x.task.emailAnchor && dropped.has(x.task.emailAnchor)) x.task.emailAnchor = null;
  }
  const emails: ReportEmail[] = sortedUse
    .slice(0, MAX_EMAILS)
    .map(({ msg, anchor, tasks, blocks }) => {
      const body = bodyOf(msg) ?? "";
      const sections: EmailSection[] = [{ kind: "body", heading: null, text: body }];
      const listed: string[] = [];
      let total = body.length;
      let haveAttachmentText = false;
      const seenLines = new Set<string>();
      addLines(seenLines, body);
      for (const a of (msg.attachments ?? []).slice(0, MAX_ATTACHMENTS)) {
        const name = scrubLine(a.filename, 120, scrub) || "attachment";
        const raw = a.text ? scrubPlainText(a.text.slice(0, MAX_ATTACHMENT_TEXT), scrub) : "";
        const text = raw ? dedupeLines(raw, seenLines) : "";
        if (text && total + text.length <= MAX_EMAIL_TOTAL) {
          sections.push({ kind: "attachment", heading: name, text });
          total += text.length;
          haveAttachmentText = true;
        } else {
          listed.push(name);
        }
      }
      if (!haveAttachmentText) {
        const seen = new Set<string>();
        for (const key of blocks) {
          const notes = sourceBlocks.get(key)!;
          const text = dedupeLines(scrubPlainText(notes.text, scrub), seenLines);
          if (!text || seen.has(text) || total + text.length > MAX_EMAIL_TOTAL) continue;
          seen.add(text);
          total += text.length;
          sections.push({ kind: "notes", heading: scrubLine(notes.title, 120, scrub) || "Attached notes", text });
        }
      }
      return {
        anchor,
        subject: scrubLine(msg.subject, 200, scrub) || "(no subject)",
        date: laDay(msg.at),
        sender: scrubLine(msg.sender, 80, scrub) || "Client",
        body,
        sections,
        listedAttachments: listed,
        gmail: msg.provider === "gmail",
        tasks,
      };
    });

  const all = groups.flatMap((g) => g.tasks);
  const pos = new Map(all.map((t, i) => [t.anchor, i]));
  for (const e of emails) e.tasks.sort((a, b) => (pos.get(a.anchor) ?? 0) - (pos.get(b.anchor) ?? 0));
  return {
    projectName: title(input.projectName) || "Project",
    generatedOn: laDay(now.toISOString()) ?? now.toISOString().slice(0, 10),
    total: all.length,
    done: all.filter((t) => t.status === "done").length,
    needsAnswer: all.filter((t) => t.blocker),
    groups,
    emails,
  };
}

/**
 * metadata_json also holds addresses and headers, so ONLY these attachment
 * facts leave this function. Inline/related parts are skipped (as in the app).
 */
export function attachmentsFromMetadata(meta: unknown): EmailAttachmentInput[] {
  const list = (meta as any)?.attachments;
  if (!Array.isArray(list)) return [];
  const out: EmailAttachmentInput[] = [];
  for (const a of list.slice(0, MAX_ATTACHMENTS)) {
    if (!a || typeof a !== "object") continue;
    if (a.related || (a.contentDisposition === "inline" && a.cid)) continue;
    out.push({
      filename: typeof a.filename === "string" ? a.filename.slice(0, 200) : null,
      contentType: typeof a.contentType === "string" ? a.contentType.slice(0, 100) : null,
      size: Number.isFinite(Number(a.size)) ? Number(a.size) : 0,
      text: typeof a.extracted_text === "string" ? a.extracted_text.slice(0, MAX_ATTACHMENT_TEXT) : null,
    });
  }
  return out;
}

type Client = any; // service-role client

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface LoadReportOptions {
  /** `project_report_links.created_by`: the report is read AS this user. Null = no emails. */
  createdBy: string | null;
  /** Default true (public link). False keeps the client's complete message text. */
  scrub?: boolean;
  /** The app's existing thread/mailbox access check, evaluated for `createdBy`. */
  canReadThread: (userId: string, threadId: string) => Promise<boolean>;
  now?: Date;
}

const MAX_THREADS = 20;
const MAX_MESSAGES = 200;

/**
 * Which referenced threads may be shown. A thread is included only when ALL hold:
 *  1. the link's creator exists (created_by not null),
 *  2. the creator can read the thread under the app's normal mailbox rules,
 *  3. the thread belongs to this project, or to a project / mailbox organization
 *     that shares an organization with this project.
 * Anything else is dropped silently. Oldest threads are kept if over the cap.
 */
export async function authorizeReferencedThreads(
  admin: Client,
  projectId: string,
  threadIds: string[],
  opts: Pick<LoadReportOptions, "createdBy" | "canReadThread">,
  /** Filled with the allowed threads whose mailbox provider is Gmail. */
  providers?: Map<string, string | null>,
): Promise<string[]> {
  if (!opts.createdBy || threadIds.length === 0) return [];

  const reportOrgs = new Set(await getProjectOrgIds(admin, projectId));

  const { data: threads, error } = await admin
    .from("email_threads")
    .select("id,project_id,mailbox_id,created_at")
    .in("id", threadIds)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  if (error) throw new Error("report thread load failed");
  const rows: any[] = threads ?? [];
  if (rows.length === 0) return [];

  const [linksRes, boxRes] = await Promise.all([
    admin.from("email_thread_projects").select("thread_id,project_id").in("thread_id", rows.map((r) => r.id)),
    admin.from("mailboxes").select("id,organization_id,provider").in("id", [...new Set(rows.map((r) => r.mailbox_id))]),
  ]);
  if (linksRes.error || boxRes.error) throw new Error("report thread scope load failed");

  const projectsOf = new Map<string, Set<string>>();
  const add = (tid: string, pid: string | null) => {
    if (!pid) return;
    const set = projectsOf.get(tid) ?? new Set<string>();
    set.add(pid);
    projectsOf.set(tid, set);
  };
  for (const r of rows) add(r.id, r.project_id);
  for (const l of linksRes.data ?? []) add(l.thread_id, l.project_id);
  const boxProvider = new Map<string, string | null>((boxRes.data ?? []).map((b: any) => [b.id, typeof b.provider === "string" ? b.provider : null]));
  const boxOrg = new Map<string, string | null>((boxRes.data ?? []).map((b: any) => [b.id, b.organization_id ?? null]));

  const allProjects = [...new Set([...projectsOf.values()].flatMap((s) => [...s]))];
  const orgsByProject = allProjects.length ? await getProjectOrgIdsMap(admin, allProjects) : new Map<string, string[]>();

  const allowed: string[] = [];
  for (const r of rows) {
    const projects = projectsOf.get(r.id) ?? new Set<string>();
    const orgs = new Set<string>();
    for (const pid of projects) for (const o of orgsByProject.get(pid) ?? []) orgs.add(o);
    const mb = boxOrg.get(r.mailbox_id);
    if (mb) orgs.add(mb);
    const inScope = projects.has(projectId) || [...orgs].some((o) => reportOrgs.has(o));
    if (!inScope) continue;
    let ok = false;
    try {
      ok = await opts.canReadThread(opts.createdBy, r.id);
    } catch {
      ok = false; // fail closed
    }
    if (ok) {
      allowed.push(r.id);
      providers?.set(r.id, boxProvider.get(r.mailbox_id) ?? null);
    }
    if (allowed.length >= MAX_THREADS) break;
  }
  return allowed;
}

/**
 * Loads the whitelisted columns for one project, then inbound messages of
 * threads that a goal or task of this project references by label AND that the
 * link's creator is authorized to read within the project's organization scope.
 * A task editor writing a thread id is therefore NOT enough to publish a thread.
 */
export async function loadClientReport(
  admin: Client,
  projectId: string,
  opts: LoadReportOptions,
): Promise<ClientReport | null> {
  const now = opts.now ?? new Date();
  const { data: project, error: pErr } = await admin
    .from("projects")
    .select("name")
    .eq("id", projectId)
    .is("deleted_at", null)
    .maybeSingle();
  if (pErr) throw new Error("report project load failed");
  if (!project) return null;

  const [goalsRes, tasksRes] = await Promise.all([
    admin
      .from("goals")
      .select("id,name,description")
      .eq("project_id", projectId)
      .is("deleted_at", null)
      .order("created_at", { ascending: true }),
    admin
      .from("tasks")
      .select("id,name,description,completed,goal_id,parent_id,created_at,completed_at")
      .eq("project_id", projectId)
      .is("deleted_at", null)
      .order("todoist_order", { ascending: true }),
  ]);
  if (goalsRes.error || tasksRes.error) throw new Error("report load failed");
  const goals: RawGoal[] = goalsRes.data ?? [];
  const tasks: RawTask[] = tasksRes.data ?? [];

  // Only threads referenced by a shown request (or its goal).
  const goalThread = new Map<string, string>();
  for (const g of goals) {
    const t = parseGoalThreadId(g.description);
    if (t) goalThread.set(g.id, t);
  }
  const referenced = new Set<string>();
  for (const t of tasks) {
    if (t.parent_id) continue;
    const p = parseTaskDescription(t.description);
    if (!p.isClientRequest) continue;
    const id = p.threadId ?? (t.goal_id ? goalThread.get(t.goal_id) : undefined);
    if (id && UUID_RE.test(id)) referenced.add(id);
  }

  const providerOf = new Map<string, string | null>();
  const threadIds = await authorizeReferencedThreads(admin, projectId, [...referenced].sort(), opts, providerOf);

  let emailMessages: EmailSourceMessage[] = [];
  if (threadIds.length > 0) {
    // Inbound only: the owner's replies are never selected. Explicit columns:
    // no address, header or attachment columns. Oldest first, so when the cap
    // is hit the newest are the ones omitted (deterministic).
    const { data: msgs, error: mErr } = await admin
      .from("email_messages")
      .select("id,thread_id,subject,body_text,body_html,sent_at,received_at,created_at,attachments:metadata_json->attachments")
      .in("thread_id", threadIds)
      .eq("direction", "inbound")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(MAX_MESSAGES);
    if (mErr) throw new Error("report email load failed");
    const rows: any[] = msgs ?? [];
    const names = new Map<string, string>();
    if (rows.length > 0) {
      const { data: parts, error: eErr } = await admin
        .from("email_participants")
        .select("message_id,display_name")
        .in("message_id", rows.map((r) => r.id))
        .eq("participant_role", "from");
      if (eErr) throw new Error("report email sender load failed");
      for (const p of parts ?? []) if (p.message_id && p.display_name) names.set(p.message_id, p.display_name);
    }
    emailMessages = rows.map((r) => ({
      id: r.id,
      threadId: r.thread_id,
      subject: r.subject ?? null,
      body: r.body_text ?? null,
      bodyHtml: r.body_html ?? null,
      at: r.sent_at ?? r.received_at ?? r.created_at ?? null,
      sender: names.get(r.id) ?? null,
      attachments: attachmentsFromMetadata({ attachments: r.attachments }),
      provider: providerOf.get(r.thread_id) ?? null,
    }));
  }

  const report = buildReport({ projectName: project.name, goals, tasks, emailMessages, now, scrub: opts.scrub });
  report.approvals = await loadApprovals(admin, projectId, !!opts.scrub);
  return report;
}

/**
 * Granted approvals for the project. Best effort: a failure here must never
 * take the whole report down, so it degrades to "no approvals". Public links
 * never reveal who approved.
 */
export async function loadApprovals(admin: Client, projectId: string, scrub: boolean): Promise<ReportApprovals> {
  const out: ReportApprovals = {};
  try {
    const { data, error } = await admin
      .from("report_task_approvals")
      .select("task_id,side,approved,approved_by_name,approved_by_email,approved_at")
      .eq("project_id", projectId)
      .eq("approved", true);
    if (error) throw new Error("approvals load failed");
    for (const r of data ?? []) {
      if ((r.side !== "tpc" && r.side !== "client") || typeof r.task_id !== "string" || !r.approved || !r.approved_at) continue;
      const by = scrub ? "" : String(r.approved_by_name || r.approved_by_email || "");
      (out[r.task_id] ??= {})[r.side as ApprovalSide] = { by, at: String(r.approved_at) };
    }
  } catch {
    console.error("Client report approvals unavailable");
    return {};
  }
  return out;
}
