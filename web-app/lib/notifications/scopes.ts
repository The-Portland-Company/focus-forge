/**
 * The five independent unsubscribe scopes. A notification carries up to five
 * (scopeType, scopeId) pairs; suppressing any one of them for a recipient stops
 * that recipient's email.
 */
export const SCOPE_TYPES = ["type", "task_parent", "section", "project", "org"] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];

export interface NotificationScope {
  scopeType: ScopeType;
  scopeId: string;
  /** Button label in the email. */
  label: string;
}

export const DEVNOTE_TASK_CREATED_TYPE = "devnote_task_created";

export function buildDevnoteScopes(input: {
  taskId: string;
  parentId?: string | null;
  sectionId?: string | null;
  projectId?: string | null;
  organizationId?: string | null;
  projectName?: string | null;
  organizationName?: string | null;
}): NotificationScope[] {
  const scopes: NotificationScope[] = [
    { scopeType: "type", scopeId: DEVNOTE_TASK_CREATED_TYPE, label: "Stop this type of notification (new DevNotes reports)" },
    // A top-level task is its own parent scope.
    { scopeType: "task_parent", scopeId: input.parentId || input.taskId, label: "Stop notifications for this task's thread" },
  ];
  if (input.sectionId) {
    scopes.push({ scopeType: "section", scopeId: input.sectionId, label: "Stop notifications for this section" });
  }
  if (input.projectId) {
    scopes.push({ scopeType: "project", scopeId: input.projectId, label: `Stop notifications for ${input.projectName || "this project"}` });
  }
  if (input.organizationId) {
    scopes.push({ scopeType: "org", scopeId: input.organizationId, label: `Stop notifications for ${input.organizationName || "this organization"}` });
  }
  return scopes;
}

export const SCOPE_DESCRIPTIONS: Record<ScopeType, string> = {
  type: "this type of notification (new DevNotes reports)",
  task_parent: "this task and its thread",
  section: "this section",
  project: "this project",
  org: "this organization",
};
