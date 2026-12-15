import { createHash } from "crypto";
import { parseGoalThreadId, parseTaskDescription, taskNumberFromTitle } from "./parse";

export type ReportStatus = "done" | "in_progress" | "waiting" | "todo";

export const STATUS_LABEL: Record<ReportStatus, string> = {
  done: "Done",
  in_progress: "In progress",
  waiting: "Waiting on you",
  todo: "To do",
};

/** The ONLY task fields that ever reach the public page. No internal ids, emails, assignees. */
export interface ReportTask {
  /** Stable in-page anchor id, e.g. "task-7". */
  anchor: string;
  title: string;
  status: ReportStatus;
  percent: number | null;
  askedOn: string | null;
  clientWording: string | null;
  proof: string | null;
  blocker: string | null;
  /** Anchor of the source email section this request links to, if any. */
  emailAnchor: string | null;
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
  body: string;
  tasks: Array<{ anchor: string; title: string }>;
}

export interface ClientReport {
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
  name: string | null;
  description: string | null;
  completed: boolean | null;
  goal_id: string | null;
  parent_id: string | null;
}

/** An INBOUND message of a thread explicitly referenced by this project's goals/tasks. */
export interface EmailSourceMessage {
  id: string;
  threadId: string;
  subject: string | null;
  body: string | null;
  at: string | null; // ISO timestamp
  sender: string | null;
}

const MAX_TITLE = 200;
const OTHER_GROUP = "Other requests";

function title(value: string | null): string {
  return (value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
}

const EMAIL_RE = /[A-Z0-9._%+'-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const ATTRIBUTION_RE = /^on\b.{0,200}\bwrote:?\s*$/i;

/**
 * Reduces a stored email body to what the client wrote in THIS message as
 * plain text: quoted history, attribution lines, forwarded headers and every
 * email address are removed. Output is still untrusted text; callers escape it.
 */
export function sanitizeEmailBody(raw: string | null | undefined, max = 6000): string {
  const lines = String(raw ?? "").slice(0, 100000).split(/\r\n|\r|\n/);
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    const two = `${t} ${(lines[i + 1] ?? "").trim()}`;
    if (
      ATTRIBUTION_RE.test(t) ||
      (/^on\b/i.test(t) && ATTRIBUTION_RE.test(two)) ||
      /^-{2,}\s*(original message|forwarded message)\s*-{2,}$/i.test(t) ||
      /^_{5,}$/.test(t) ||
      /^from:\s.*$/i.test(t) && /^(sent|date|to|subject):/i.test((lines[i + 1] ?? "").trim())
    ) {
      break; // everything after is quoted history
    }
    if (t.startsWith(">")) continue;
    kept.push(line.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ""));
  }
  return kept
    .join("\n")
    .replace(EMAIL_RE, "[email hidden]")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, max);
}

function scrubLine(value: string | null | undefined, max: number): string {
  return title(String(value ?? "").replace(EMAIL_RE, "[email hidden]")).slice(0, max);
}

/** Picks the message a request refers to: same day as asked, else latest before, else earliest. */
export function pickMessage(messages: EmailSourceMessage[], askedOn: string | null): EmailSourceMessage | null {
  if (messages.length === 0) return null;
  const sorted = [...messages].sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
  if (!askedOn) return sorted[0];
  const day = (m: EmailSourceMessage) => (m.at ?? "").slice(0, 10);
  const same = sorted.find((m) => day(m) === askedOn);
  if (same) return same;
  const before = sorted.filter((m) => day(m) !== "" && day(m) <= askedOn);
  return before.length ? before[before.length - 1] : sorted[0];
}

/** Pure: raw rows in (already ordered), whitelisted report out. */
export function buildReport(input: {
  projectName: string | null;
  goals: RawGoal[];
  tasks: RawTask[];
  /** Inbound messages keyed by thread id, already restricted to referenced threads. */
  emailMessages?: EmailSourceMessage[];
  now?: Date;
}): ClientReport {
  const now = input.now ?? new Date();
  const goalName = new Map<string, string>();
  const goalThread = new Map<string, string>();
  const goalOrder: string[] = [];
  for (const g of input.goals) {
    goalName.set(g.id, title(g.name) || "Untitled");
    const t = parseGoalThreadId(g.description);
    if (t) goalThread.set(g.id, t);
    goalOrder.push(g.id);
  }

  const messagesByThread = new Map<string, EmailSourceMessage[]>();
  for (const m of input.emailMessages ?? []) {
    const list = messagesByThread.get(m.threadId) ?? [];
    list.push(m);
    messagesByThread.set(m.threadId, list);
  }

  const usedAnchors = new Set<string>();
  const emailUse = new Map<string, { msg: EmailSourceMessage; anchor: string; tasks: ReportEmail["tasks"] }>();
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
    const msg = threadId ? pickMessage(messagesByThread.get(threadId) ?? [], parsed.askedOn) : null;
    if (msg) {
      let use = emailUse.get(msg.id);
      if (!use) {
        const hash = createHash("sha256").update(msg.id).digest("hex").slice(0, 8);
        use = { msg, anchor: `email-${hash}`, tasks: [] };
        emailUse.set(msg.id, use);
      }
      emailAnchor = use.anchor;
    }

    const task: ReportTask = {
      anchor,
      title: name,
      status,
      percent: status === "in_progress" || status === "waiting" ? parsed.percent : null,
      askedOn: parsed.askedOn,
      clientWording: parsed.clientWording,
      proof: parsed.proof,
      // A completed task never asks the client anything.
      blocker: t.completed ? null : parsed.blocker,
      emailAnchor,
    };
    if (msg) emailUse.get(msg.id)!.tasks.push({ anchor, title: name });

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

  const emails: ReportEmail[] = [...emailUse.values()]
    .sort((a, b) => (a.msg.at ?? "").localeCompare(b.msg.at ?? ""))
    .map(({ msg, anchor, tasks }) => ({
      anchor,
      subject: scrubLine(msg.subject, 200) || "(no subject)",
      date: msg.at && /^\d{4}-\d{2}-\d{2}/.test(msg.at) ? msg.at.slice(0, 10) : null,
      sender: scrubLine(msg.sender, 80) || "Client",
      body: sanitizeEmailBody(msg.body),
      tasks,
    }));

  const all = groups.flatMap((g) => g.tasks);
  const pos = new Map(all.map((t, i) => [t.anchor, i]));
  for (const e of emails) e.tasks.sort((a, b) => (pos.get(a.anchor) ?? 0) - (pos.get(b.anchor) ?? 0));
  return {
    projectName: title(input.projectName) || "Project",
    generatedOn: now.toISOString().slice(0, 10),
    total: all.length,
    done: all.filter((t) => t.status === "done").length,
    needsAnswer: all.filter((t) => t.blocker),
    groups,
    emails,
  };
}

type Client = any; // service-role client

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Loads the whitelisted columns for one project, then ONLY the inbound
 * messages of threads that a goal or task of this project explicitly
 * references (label line with a Forge thread id). A referenced thread that
 * belongs to another project is still allowed: the reference is the grant.
 */
export async function loadClientReport(
  admin: Client,
  projectId: string,
  now: Date = new Date(),
): Promise<ClientReport | null> {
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
      .select("name,description,completed,goal_id,parent_id")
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
  const threadIds = new Set<string>();
  for (const t of tasks) {
    if (t.parent_id) continue;
    const p = parseTaskDescription(t.description);
    if (!p.isClientRequest) continue;
    const id = p.threadId ?? (t.goal_id ? goalThread.get(t.goal_id) : undefined);
    if (id && UUID_RE.test(id)) threadIds.add(id);
  }

  let emailMessages: EmailSourceMessage[] = [];
  if (threadIds.size > 0) {
    const ids = [...threadIds].slice(0, 20);
    // Inbound only: the owner's replies are never selected. Explicit columns:
    // no address, header or attachment columns.
    const { data: msgs, error: mErr } = await admin
      .from("email_messages")
      .select("id,thread_id,subject,body_text,sent_at,received_at,created_at")
      .in("thread_id", ids)
      .eq("direction", "inbound")
      .order("created_at", { ascending: true })
      .limit(200);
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
      at: r.sent_at ?? r.received_at ?? r.created_at ?? null,
      sender: names.get(r.id) ?? null,
    }));
  }

  return buildReport({ projectName: project.name, goals, tasks, emailMessages, now });
}
