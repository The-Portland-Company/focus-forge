import { parseTaskDescription } from "./parse";

export type ReportStatus = "done" | "in_progress" | "waiting" | "todo";

export const STATUS_LABEL: Record<ReportStatus, string> = {
  done: "Done",
  in_progress: "In progress",
  waiting: "Waiting on you",
  todo: "To do",
};

/** The ONLY fields that ever reach the public page. No ids, emails, assignees. */
export interface ReportTask {
  title: string;
  status: ReportStatus;
  percent: number | null;
  askedOn: string | null;
  clientWording: string | null;
  proof: string | null;
  blocker: string | null;
}

export interface ReportGroup {
  goalName: string;
  tasks: ReportTask[];
}

export interface ClientReport {
  projectName: string;
  generatedOn: string; // ISO date
  total: number;
  done: number;
  needsAnswer: ReportTask[];
  groups: ReportGroup[];
}

export interface RawGoal {
  id: string;
  name: string | null;
}
export interface RawTask {
  name: string | null;
  description: string | null;
  completed: boolean | null;
  goal_id: string | null;
  parent_id: string | null;
}

const MAX_TITLE = 200;
const OTHER_GROUP = "Other requests";

function title(value: string | null): string {
  return (value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
}

/** Pure: raw rows in (already ordered), whitelisted report out. */
export function buildReport(input: {
  projectName: string | null;
  goals: RawGoal[];
  tasks: RawTask[];
  now?: Date;
}): ClientReport {
  const now = input.now ?? new Date();
  const goalName = new Map<string, string>();
  const goalOrder: string[] = [];
  for (const g of input.goals) {
    goalName.set(g.id, title(g.name) || "Untitled");
    goalOrder.push(g.id);
  }

  const byGoal = new Map<string, ReportTask[]>();
  for (const t of input.tasks) {
    if (t.parent_id) continue; // top-level requests only
    const parsed = parseTaskDescription(t.description);
    if (!parsed.isClientRequest) continue; // default-deny: unlabelled tasks are not shown
    const name = title(t.name);
    if (!name) continue;

    let status: ReportStatus;
    if (t.completed) status = "done";
    else if (parsed.blocker) status = "waiting";
    else if (parsed.hasStatus || (parsed.percent ?? 0) > 0) status = "in_progress";
    else status = "todo";

    const task: ReportTask = {
      title: name,
      status,
      percent: status === "in_progress" || status === "waiting" ? parsed.percent : null,
      askedOn: parsed.askedOn,
      clientWording: parsed.clientWording,
      proof: parsed.proof,
      // A completed task never asks the client anything.
      blocker: t.completed ? null : parsed.blocker,
    };
    // Unknown goal ids (deleted goal) fall into "Other requests".
    const key = t.goal_id && goalName.has(t.goal_id) ? t.goal_id : "";
    const list = byGoal.get(key) ?? [];
    list.push(task);
    byGoal.set(key, list);
  }

  const groups: ReportGroup[] = [];
  for (const id of goalOrder) {
    const tasks = byGoal.get(id);
    if (tasks?.length) groups.push({ goalName: goalName.get(id)!, tasks });
  }
  const other = byGoal.get("");
  if (other?.length) groups.push({ goalName: OTHER_GROUP, tasks: other });

  const all = groups.flatMap((g) => g.tasks);
  return {
    projectName: title(input.projectName) || "Project",
    generatedOn: now.toISOString().slice(0, 10),
    total: all.length,
    done: all.filter((t) => t.status === "done").length,
    needsAnswer: all.filter((t) => t.blocker),
    groups,
  };
}

type Client = any; // service-role client

/** Loads the whitelisted columns for one project and builds the report. */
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
      .select("id,name")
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

  return buildReport({
    projectName: project.name,
    goals: goalsRes.data ?? [],
    tasks: tasksRes.data ?? [],
    now,
  });
}
