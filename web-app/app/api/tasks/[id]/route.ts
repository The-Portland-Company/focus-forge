import { NextRequest, NextResponse } from "next/server";
import { SupabaseAdapter } from "@/lib/db/supabase-adapter";
import { sendTaskLifecycleNotifications } from "@/lib/task-notifications";
import { normalizeRichText } from "@/lib/rich-text-sanitize";
import { normalizeTaskContentFields } from "@/lib/devnotes-meta";
import { getAdminClient } from "@/lib/supabase/admin";
import { maybeCreateAIMemoryFromEvent } from "@/lib/ai-memory/write";
import type { EventType } from "@/lib/ai-memory/types";
import {
  COMPLETION_BLOCKED_CODE,
  isCompletionBlockedError,
} from "@/lib/devnotes-unauth";
import { requireViewerOrUnauthorized } from "@/lib/auth/require-viewer";

export async function GET(
  request: NextRequest,
  props: { params: Promise<{ id: string }> },
) {
  try {
    const params = await props.params;
    const viewerResult = await requireViewerOrUnauthorized();

    if (viewerResult instanceof NextResponse) return viewerResult;

    const { supabase, user } = viewerResult;

    const session = { user };

    const adapter = new SupabaseAdapter(supabase, session.user.id);
    const task = await adapter.getTask(params.id).catch(() => null);

    if (!task) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 });
    }

    return NextResponse.json(task);
  } catch (error) {
    console.error("GET /api/tasks/[id] error:", error);
    return NextResponse.json({ error: "Failed to get task" }, { status: 500 });
  }
}

export async function PUT(
  request: NextRequest,
  props: { params: Promise<{ id: string }> },
) {
  try {
    const params = await props.params;
    const updates = await request.json();

    const viewerResult = await requireViewerOrUnauthorized();
    if (viewerResult instanceof NextResponse) return viewerResult;
    const { supabase, user } = viewerResult;
    const { data: existingTask } = (await (supabase as any)
      .from("tasks")
      .select(
        "id,name,description,assigned_to,project_id,priority,time_estimate,due_date,section_id",
      )
      .eq("id", params.id)
      .maybeSingle()) as { data: any };
    const adapter = new SupabaseAdapter(supabase, user.id);

    // If a goal is (re)assigned to a non-null value, it must be a live goal in
    // the task's project (mirrors how sectionId moves are validated elsewhere).
    const goalId = updates?.goalId ?? updates?.goal_id ?? undefined;
    if (typeof goalId === "string" && goalId) {
      const targetProjectId =
        updates?.projectId ?? existingTask?.project_id ?? null;
      const { data: goal } = await supabase
        .from("goals")
        .select("id,project_id")
        .eq("id", goalId)
        .is("deleted_at", null)
        .maybeSingle();

      if (!goal) {
        return NextResponse.json(
          { error: "goalId must reference a live goal" },
          { status: 400 },
        );
      }
      if (targetProjectId && (goal as any).project_id !== targetProjectId) {
        return NextResponse.json(
          { error: "goalId must reference a goal in the same project" },
          { status: 400 },
        );
      }
    }

    const normalizedTaskContent =
      updates?.description !== undefined ||
      updates?.devnotesMeta !== undefined ||
      updates?.devnotes_meta !== undefined
        ? normalizeTaskContentFields({
            description:
              updates?.description !== undefined
                ? normalizeRichText(updates.description)
                : undefined,
            devnotesMeta: updates?.devnotesMeta,
            devnotes_meta: updates?.devnotes_meta,
          })
        : null;
    const payload = {
      ...updates,
      ...(normalizedTaskContent
        ? {
            description: normalizedTaskContent.description,
            devnotes_meta: normalizedTaskContent.devnotesMeta,
          }
        : {}),
      updated_at: new Date().toISOString(),
    };

    try {
      // The web session is a signed-in human, so it may clear the
      // "User Reported — Unauthenticated" flag (clearing and completing are
      // separate requests; completing a flagged task is refused).
      const updatedTask = await adapter.updateTask(
        params.id,
        payload,
        updates?.clearUnauthenticatedFlag === true
          ? { clearUnauthenticatedBy: user.id }
          : undefined,
      );
      if (!updatedTask) {
        return NextResponse.json({ error: "Task not found" }, { status: 404 });
      }

      void sendTaskLifecycleNotifications({
        taskId: updatedTask.id,
        actorUserId: user.id,
        previousAssignedTo: existingTask?.assigned_to || null,
        previousText: [
          existingTask?.name || "",
          existingTask?.description || "",
        ]
          .filter(Boolean)
          .join("\n"),
      });

      // AI-memory write hooks: learn from user corrections (best-effort).
      // Skip when the update originates from Todoist sync.
      const isTodoistSync =
        updates?.todoistId !== undefined ||
        updates?.todoist_id !== undefined ||
        updates?.lastTodoistSync !== undefined ||
        updates?.last_todoist_sync !== undefined ||
        updates?.todoistSyncToken !== undefined ||
        updates?.__source === "todoist" ||
        request.headers.get("x-todoist-sync") === "true";

      if (existingTask && !isTodoistSync) {
        void (async () => {
          try {
            const admin = getAdminClient();
            const taskText = [updatedTask.name, updatedTask.description]
              .filter(Boolean)
              .join("\n");

            const diffs: Array<{
              eventType: EventType;
              key: string;
              before: unknown;
              after: unknown;
            }> = [];

            const newProjectId = (updatedTask as any).projectId ?? null;
            if (
              newProjectId !== undefined &&
              newProjectId !== (existingTask as any).project_id
            ) {
              diffs.push({
                eventType: "user_moved_task_project",
                key: "project_id",
                before: (existingTask as any).project_id,
                after: newProjectId,
              });
            }

            const newPriority = (updatedTask as any).priority ?? null;
            if (
              newPriority !== undefined &&
              newPriority !== (existingTask as any).priority
            ) {
              diffs.push({
                eventType: "user_changed_priority",
                key: "priority",
                before: (existingTask as any).priority,
                after: newPriority,
              });
            }

            const newEstimate = (updatedTask as any).timeEstimate ?? null;
            if (
              newEstimate !== undefined &&
              newEstimate !== (existingTask as any).time_estimate
            ) {
              diffs.push({
                eventType: "user_changed_estimate",
                key: "time_estimate",
                before: (existingTask as any).time_estimate,
                after: newEstimate,
              });
            }

            const newDueDate = (updatedTask as any).dueDate ?? null;
            if (
              newDueDate !== undefined &&
              newDueDate !== (existingTask as any).due_date
            ) {
              diffs.push({
                eventType: "user_changed_due_date",
                key: "due_date",
                before: (existingTask as any).due_date,
                after: newDueDate,
              });
            }

            const newSectionId = (updatedTask as any).sectionId ?? null;
            if (
              newSectionId !== undefined &&
              newSectionId !== (existingTask as any).section_id
            ) {
              diffs.push({
                eventType: "user_changed_category",
                key: "section_id",
                before: (existingTask as any).section_id,
                after: newSectionId,
              });
            }

            for (const diff of diffs) {
              await maybeCreateAIMemoryFromEvent(admin, {
                user_id: user.id,
                source_type: "task",
                source_id: updatedTask.id,
                event_type: diff.eventType,
                before_json: { task: taskText, [diff.key]: diff.before },
                after_json: { task: taskText, [diff.key]: diff.after },
                reason: "user_corrected",
              });
            }
          } catch (e) {
            console.error("AI-memory task hook failed:", e);
          }
        })();
      }

      return NextResponse.json(updatedTask);
    } catch (error) {
      if (isCompletionBlockedError(error)) {
        return NextResponse.json(
          { error: error.message, code: COMPLETION_BLOCKED_CODE },
          { status: 409 },
        );
      }
      console.error("PUT /api/tasks/[id] caught error:", error);
      return NextResponse.json(
        { error: "Failed to update task" },
        { status: 500 },
      );
    }
  } catch (error) {
    console.error("PUT /api/tasks/[id] error:", error);
    return NextResponse.json(
      { error: "Failed to update task" },
      { status: 500 },
    );
  }
}

export async function DELETE(
  request: NextRequest,
  props: { params: Promise<{ id: string }> },
) {
  try {
    const params = await props.params;

    const viewerResult = await requireViewerOrUnauthorized();
    if (viewerResult instanceof NextResponse) return viewerResult;
    const { supabase, user } = viewerResult;

    // Snapshot the task (org via its project + name) for the audit entry
    // before the soft-delete runs. Best-effort: a failure here is ignored.
    const { data: taskRow } = (await (supabase as any)
      .from("tasks")
      .select("name,project_id,projects(organization_id)")
      .eq("id", params.id)
      .maybeSingle()) as {
      data: {
        name: string | null;
        project_id: string | null;
        projects: { organization_id: string | null } | null;
      } | null;
    };

    const { data: batchId, error } = await supabase.rpc("soft_delete_entity", {
      p_entity_type: "task",
      p_entity_id: params.id,
    });

    if (error) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 });
    }

    const organizationId = taskRow?.projects?.organization_id ?? null;
    if (organizationId) {
      const adapter = new SupabaseAdapter(supabase, user.id);
      await adapter.writeAuditLog({
        organizationId,
        actorUserId: user.id,
        action: "task.delete",
        entityType: "task",
        entityId: params.id,
        metadata: { name: taskRow?.name ?? null, batchId },
      });
    }

    return NextResponse.json({ success: true, batchId });
  } catch (error) {
    console.error("DELETE /api/tasks/[id] error:", error);
    return NextResponse.json(
      { error: "Failed to delete task" },
      { status: 500 },
    );
  }
}
