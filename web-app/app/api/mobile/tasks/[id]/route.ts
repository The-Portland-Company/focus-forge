import { NextRequest, NextResponse } from "next/server";
import {
  createServiceSupabase,
  fetchLiveGoal,
  getMobileAdapterForUser,
  isMobileProjectAccessible,
  mobileFailure,
  mobileProjectNotFound,
  mobileSuccess,
  normalizeTaskInput,
  resolveMobileTaskProjectIds,
  serializeMobileTask,
  verifyMobileAccessTokenOrPat,
} from "@/lib/mobile/api";
import { getAdminClient } from "@/lib/supabase/admin";
import { sendTaskLifecycleNotifications } from "@/lib/task-notifications";
import { normalizeTaskContentFields } from "@/lib/devnotes-meta";
import {
  COMPLETION_BLOCKED_CODE,
  isCompletionBlockedError,
  isHumanActor,
} from "@/lib/devnotes-unauth";
import { normalizeRichText } from "@/lib/rich-text-sanitize";

export async function GET(
  request: NextRequest,
  props: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await verifyMobileAccessTokenOrPat(
      request.headers.get("authorization"),
    );

    if (!auth.ok) {
      return NextResponse.json(auth.error, { status: auth.status });
    }

    const params = await props.params;
    const adapter = await getMobileAdapterForUser(auth.user.id);
    const task = await adapter.getTask(params.id);

    if (!task) {
      return NextResponse.json(
        mobileFailure("task_not_found", "Task not found for current user"),
        { status: 404 },
      );
    }

    return NextResponse.json(mobileSuccess(serializeMobileTask(task)), {
      status: 200,
    });
  } catch (error) {
    return NextResponse.json(
      mobileFailure("internal_error", "Failed to fetch task", error),
      { status: 500 },
    );
  }
}

export async function PATCH(
  request: NextRequest,
  props: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await verifyMobileAccessTokenOrPat(
      request.headers.get("authorization"),
    );

    if (!auth.ok) {
      return NextResponse.json(auth.error, { status: auth.status });
    }

    const params = await props.params;
    const raw = await request.json();
    let payload: ReturnType<typeof normalizeTaskInput>;
    try {
      payload = normalizeTaskInput(raw);
    } catch (validationError) {
      return NextResponse.json(
        { error: validationError instanceof Error ? validationError.message : "Invalid task payload" },
        { status: 400 },
      );
    }
    const normalizedTaskContent =
      payload.description !== undefined ||
      payload.devnotes_meta !== undefined ||
      raw?.devnotesMeta !== undefined
        ? normalizeTaskContentFields({
            description:
              typeof payload.description === "string"
                ? normalizeRichText(payload.description)
                : undefined,
            devnotesMeta: raw?.devnotesMeta,
            devnotes_meta:
              typeof payload.devnotes_meta === "string"
                ? payload.devnotes_meta
                : undefined,
          })
        : null;
    const admin = getAdminClient();
    const serviceSupabase = createServiceSupabase();
    const { data: existingTask } = await admin
      .from("tasks")
      .select("id,name,description,assigned_to,project_id")
      .eq("id", params.id)
      .maybeSingle();

    // Goal association: when goal_id is set, it must reference a live goal in
    // the same project as the task.
    if (typeof payload.goal_id === "string" && payload.goal_id) {
      const goal = await fetchLiveGoal(serviceSupabase, payload.goal_id);
      if (!goal) {
        return NextResponse.json(
          mobileFailure("validation_error", "goal_id must reference a live goal"),
          { status: 400 },
        );
      }
      const taskProject =
        typeof payload.project_id === "string"
          ? payload.project_id
          : (existingTask?.project_id as string | undefined);
      if (taskProject && taskProject !== goal.project_id) {
        return NextResponse.json(
          mobileFailure(
            "validation_error",
            "goal_id must belong to the same project as the task",
          ),
          { status: 400 },
        );
      }
    }

    // Confirm project access on both the task's current project (in case the
    // caller never had access to it in the first place) and every project
    // the update references via project_id, goal_id, section_id or
    // parent_id — a caller could otherwise send an accessible project_id
    // alongside a goal_id/section_id/parent_id belonging to a *different*,
    // inaccessible project. Tasks are written with a service-role client, so
    // this is the only access check that matters here — see
    // resolveMobileTaskProjectIds / isMobileProjectAccessible for the shared
    // rule reused from GET/POST /api/mobile/projects/[id]/tasks.
    const projectIdsToCheck = new Set<string>();
    if (typeof existingTask?.project_id === "string" && existingTask.project_id) {
      projectIdsToCheck.add(existingTask.project_id);
    }
    const targetProjectIds = await resolveMobileTaskProjectIds(
      serviceSupabase,
      payload,
    );
    targetProjectIds.forEach((id) => projectIdsToCheck.add(id));

    for (const projectId of projectIdsToCheck) {
      const hasAccess = await isMobileProjectAccessible(
        auth.user.id,
        projectId,
      );
      if (!hasAccess) {
        return NextResponse.json(mobileProjectNotFound(), { status: 404 });
      }
    }

    // Clearing the "User Reported — Unauthenticated" flag is reserved for a
    // signed-in human (Supabase session JWT, or a TPC client allow-listed in
    // FORGE_HUMAN_TPC_CLIENT_IDS). PATs and agent TPC tokens are refused.
    const wantsClear =
      raw?.clear_unauthenticated_flag === true ||
      raw?.clearUnauthenticatedFlag === true;
    if (wantsClear && !isHumanActor(auth as any)) {
      return NextResponse.json(
        mobileFailure(
          "forbidden",
          "Only a signed-in human can clear the unauthenticated-report flag",
        ),
        { status: 403 },
      );
    }

    const adapter = await getMobileAdapterForUser(auth.user.id);
    let updated;
    try {
      updated = await adapter.updateTask(
        params.id,
        {
          ...payload,
          ...(normalizedTaskContent
            ? {
                description: normalizedTaskContent.description,
                devnotes_meta: normalizedTaskContent.devnotesMeta,
              }
            : {}),
          updated_at: new Date().toISOString(),
        },
        wantsClear ? { clearUnauthenticatedBy: auth.user.id } : undefined,
      );
    } catch (error) {
      if (isCompletionBlockedError(error)) {
        return NextResponse.json(
          mobileFailure(COMPLETION_BLOCKED_CODE, error.message),
          { status: 409 },
        );
      }
      throw error;
    }

    void sendTaskLifecycleNotifications({
      taskId: updated.id,
      actorUserId: auth.user.id,
      previousAssignedTo: existingTask?.assigned_to || null,
      previousText: [existingTask?.name || "", existingTask?.description || ""]
        .filter(Boolean)
        .join("\n"),
    });

    return NextResponse.json(mobileSuccess(serializeMobileTask(updated)), {
      status: 200,
    });
  } catch (error) {
    return NextResponse.json(
      mobileFailure("internal_error", "Failed to update task", error),
      { status: 500 },
    );
  }
}

export async function DELETE(
  request: NextRequest,
  props: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await verifyMobileAccessTokenOrPat(
      request.headers.get("authorization"),
    );

    if (!auth.ok) {
      return NextResponse.json(auth.error, { status: auth.status });
    }

    const params = await props.params;
    const adapter = await getMobileAdapterForUser(auth.user.id);
    await adapter.deleteTask(params.id);

    return NextResponse.json(mobileSuccess({ success: true }), { status: 200 });
  } catch (error) {
    return NextResponse.json(
      mobileFailure("internal_error", "Failed to delete task", error),
      { status: 500 },
    );
  }
}
