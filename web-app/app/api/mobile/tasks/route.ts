import { ensureAgentTaskEstimate } from "@/lib/ai-estimator/auto-estimate";
import { NextRequest, NextResponse } from "next/server";
import {
  createServiceSupabase,
  fetchLiveGoal,
  filterTasksByView,
  getMobileAdapterForUser,
  getVisibleMobileUserIds,
  isMobileProjectAccessible,
  mobileFailure,
  mobileProjectNotFound,
  mobileSuccess,
  normalizeTaskInput,
  resolveMobileTaskProjectIds,
  serializeMobileTask,
  serializeMobileTasks,
  verifyMobileAccessTokenOrPat,
} from "@/lib/mobile/api";
import {
  sendTaskLifecycleNotifications,
  sendTaskCreatedNotification,
} from "@/lib/task-notifications";
import {
  decodeDevnotesMeta,
  normalizeTaskContentFields,
} from "@/lib/devnotes-meta";
import {
  deriveUnauthenticated,
  resolveCreateAssignee,
} from "@/lib/devnotes-unauth";
import { parseDevnotesMetaObject } from "@/lib/devnotes-unauth-shared";
import { normalizeRichText } from "@/lib/rich-text-sanitize";
import { PRIME_AGENT_USER_ID } from "@/lib/agents/prime-agent";

export async function GET(request: NextRequest) {
  try {
    const auth = await verifyMobileAccessTokenOrPat(
      request.headers.get("authorization"),
      ["read", "write", "admin"],
    );

    if (!auth.ok) {
      return NextResponse.json(auth.error, { status: auth.status });
    }

    const visibleUserIds = await getVisibleMobileUserIds(auth.user.id);
    const view = request.nextUrl.searchParams.get("view") || "all";
    const projectId =
      request.nextUrl.searchParams.get("projectId") || undefined;

    const taskGroups = await Promise.all(
      visibleUserIds.map(async (userId) => {
        const adapter = await getMobileAdapterForUser(userId);
        return adapter.getTasks(projectId);
      }),
    );
    const mergedById = new Map<string, any>();
    taskGroups.flat().forEach((task: any) => {
      mergedById.set(task.id, task);
    });
    const tasks = Array.from(mergedById.values());
    const filtered = filterTasksByView(tasks, view);

    return NextResponse.json(
      mobileSuccess(serializeMobileTasks(filtered), {
        view,
        project_id: projectId || null,
        count: filtered.length,
        source_user_count: visibleUserIds.length,
      }),
      { status: 200 },
    );
  } catch (error) {
    return NextResponse.json(
      mobileFailure("internal_error", "Failed to fetch tasks", error),
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await verifyMobileAccessTokenOrPat(
      request.headers.get("authorization"),
      ["write", "admin"],
    );

    if (!auth.ok) {
      return NextResponse.json(auth.error, { status: auth.status });
    }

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

    if (!payload.name || typeof payload.name !== "string") {
      return NextResponse.json(
        mobileFailure("validation_error", "Task name is required"),
        { status: 400 },
      );
    }

    // Goal association: validate + inherit section/project from the goal.
    const serviceSupabase = createServiceSupabase();
    let goalId =
      typeof payload.goal_id === "string" ? payload.goal_id : undefined;
    const parentId =
      typeof payload.parent_id === "string" ? payload.parent_id : undefined;

    // A subtask with no explicit goal inherits its parent's goal_id.
    if (!goalId && parentId) {
      const { data: parent } = await serviceSupabase
        .from("tasks")
        .select("goal_id")
        .eq("id", parentId)
        .is("deleted_at", null)
        .maybeSingle();
      if (parent?.goal_id) {
        goalId = parent.goal_id as string;
        payload.goal_id = goalId;
      }
    }

    if (goalId) {
      const goal = await fetchLiveGoal(serviceSupabase, goalId);
      if (!goal) {
        return NextResponse.json(
          mobileFailure("validation_error", "goal_id must reference a live goal"),
          { status: 400 },
        );
      }

      let effectiveProject =
        typeof payload.project_id === "string" ? payload.project_id : undefined;
      if (!effectiveProject && typeof payload.section_id === "string") {
        const { data: section } = await serviceSupabase
          .from("sections")
          .select("project_id")
          .eq("id", payload.section_id)
          .is("deleted_at", null)
          .maybeSingle();
        effectiveProject = (section?.project_id as string) || undefined;
      }

      if (effectiveProject && effectiveProject !== goal.project_id) {
        return NextResponse.json(
          mobileFailure(
            "validation_error",
            "goal_id must belong to the same project as the task",
          ),
          { status: 400 },
        );
      }

      // Inherit project + section when the task named only a goal.
      if (payload.project_id === undefined) payload.project_id = goal.project_id;
      if (payload.section_id === undefined) payload.section_id = goal.section_id;
    }

    // Unauthenticated-submission flag (see lib/devnotes-unauth.ts contract).
    // Derived server-side from the submission path, never from the body; the
    // adapter discards any flag fields in the client's meta and stamps this.
    let unauthenticatedReport = false;
    if (
      normalizedTaskContent?.devnotesMeta &&
      parseDevnotesMetaObject(normalizedTaskContent.devnotesMeta)
    ) {
      unauthenticatedReport = deriveUnauthenticated({
        headers: request.headers,
        metaToken: normalizedTaskContent.devnotesMeta,
      });
    }

    // DevNotes attribution: a bug report is created server-side through the
    // shared Focus Forge PAT, so without this the task's `created_by` would be
    // the PAT owner rather than the person who filed the report. The DevNotes
    // package stamps the real reporter into the meta token (`creator_email`);
    // resolve that to a Forge profile and credit them. Reporters authenticate
    // through their app's own IdP, so their token subject is NOT a Forge user
    // id — email is the only stable join. Falls back to the PAT owner (adapter
    // default) when there is no meta email or it matches no Forge profile.
    let reporterCreatedBy: string | undefined;
    const reporterEmail = (() => {
      const meta = decodeDevnotesMeta(
        normalizedTaskContent?.devnotesMeta ||
          (typeof payload.devnotes_meta === "string"
            ? payload.devnotes_meta
            : null) ||
          (typeof payload.description === "string"
            ? payload.description
            : null),
      );
      const email = meta?.creator_email;
      return typeof email === "string" && email.trim() ? email.trim() : null;
    })();
    // An unauthenticated reporter's email is unverified: never use it to credit
    // a real Forge profile.
    if (reporterEmail && !unauthenticatedReport) {
      const { data: reporter } = await serviceSupabase
        .from("profiles")
        .select("id")
        .ilike("email", reporterEmail)
        .maybeSingle();
      if (reporter?.id) reporterCreatedBy = String(reporter.id);
    }

    // Resolve every project this write references (project_id, plus
    // goal_id/section_id/parent_id when supplied — a caller could otherwise
    // send an accessible project_id alongside a goal_id/section_id/parent_id
    // belonging to a *different*, inaccessible project) and confirm the
    // caller can access all of them. Tasks use a service-role client, so
    // this app-layer check is the only thing standing between an
    // authenticated-but-unrelated-org caller and writing into someone else's
    // project. project-less (inbox) tasks are exempt.
    const targetProjectIds = await resolveMobileTaskProjectIds(
      serviceSupabase,
      payload,
    );
    for (const targetProjectId of targetProjectIds) {
      const hasAccess = await isMobileProjectAccessible(
        auth.user.id,
        targetProjectId,
      );
      if (!hasAccess) {
        return NextResponse.json(mobileProjectNotFound(), { status: 404 });
      }
    }

    const adapter = await getMobileAdapterForUser(auth.user.id);
    const now = new Date().toISOString();

    const newTask = await adapter.createTask(
      {
      ...payload,
      ...(reporterCreatedBy ? { created_by: reporterCreatedBy } : {}),
      // `source` is never taken from the request body (normalizeTaskInput
      // strips it); it's derived from the authenticated TPC Auth client, if
      // any.
      ...("tpcSource" in auth && auth.tpcSource ? { source: auth.tpcSource } : {}),
      ...(normalizedTaskContent
        ? {
            description: normalizedTaskContent.description,
            devnotes_meta: normalizedTaskContent.devnotesMeta,
          }
        : {}),
      // Tasks created programmatically default to the Prime Agent agent user unless
      // the caller explicitly assigns them to someone else.
      // Unauthenticated DevNote reports are never auto-assigned.
      assigned_to: resolveCreateAssignee({
        requested: payload.assigned_to as string | null | undefined,
        unauthenticated: unauthenticatedReport,
        defaultAssignee: PRIME_AGENT_USER_ID,
      }),
      created_at: payload.created_at || now,
      updated_at: now,
      completed: payload.completed ?? false,
      priority: payload.priority ?? 4,
      },
      { unauthenticated: unauthenticatedReport },
    );

    void sendTaskLifecycleNotifications({
      taskId: newTask.id,
      actorUserId: auth.user.id,
      previousAssignedTo: null,
      previousText: "",
    });

    // Agent-created tasks always get a time estimate.
    const created = newTask as any;
    const agentCreated =
      Boolean(created.agentName ?? created.agent_name) ||
      Boolean(created.source) ||
      Boolean(created.requiresHitl ?? created.requires_hitl) ||
      (created.assignedTo ?? created.assigned_to) === PRIME_AGENT_USER_ID;
    if (agentCreated && (created.timeEstimate ?? created.time_estimate) == null) {
      void ensureAgentTaskEstimate(serviceSupabase, newTask.id, auth.user.id);
    }

    void sendTaskCreatedNotification({
      taskId: newTask.id,
      actorUserId: auth.user.id,
    });

    return NextResponse.json(mobileSuccess(serializeMobileTask(newTask)), {
      status: 201,
    });
  } catch (error) {
    return NextResponse.json(
      mobileFailure("internal_error", "Failed to create task", error),
      { status: 500 },
    );
  }
}
