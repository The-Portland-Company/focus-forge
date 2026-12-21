import { NextResponse } from "next/server";
import { SupabaseAdapter } from "@/lib/db/supabase-adapter";
import { requireViewerOrUnauthorized } from "@/lib/auth/require-viewer";

// Fast, per-project scoped read for the `project-<id>` view. The monolithic
// /api/database load walks every project + up to 2000 tasks and can take many
// seconds (or 504) on a large workspace; this returns ONLY the tasks, sections
// and goals of the one project being viewed so the body paints quickly. The
// client unions the result into its database state (never evicting other
// projects' rows — the sidebar needs all-project counts) and the authoritative
// monolithic load reconciles behind it.

function toSectionResponse(row: any) {
  return {
    id: row.id,
    name: row.name,
    projectId: row.project_id,
    parentId: row.parent_id || undefined,
    goalId: row.goal_id || undefined,
    color: row.color || undefined,
    description: row.description || undefined,
    icon: row.icon || undefined,
    order: row.order_index ?? row.todoist_order ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    todoistId: row.todoist_id || undefined,
    todoistOrder: row.todoist_order ?? undefined,
    todoistCollapsed: row.todoist_collapsed ?? undefined,
  };
}

function toGoalResponse(row: any) {
  return {
    id: row.id,
    sectionId: row.section_id || undefined,
    parentGoalId: row.parent_goal_id || undefined,
    projectId: row.project_id,
    name: row.name,
    description: row.description || undefined,
    completed: row.completed ?? false,
    completedAt: row.completed_at || undefined,
    order: row.order_index ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function GET(
  _request: Request,
  props: { params: Promise<{ id: string }> },
) {
  try {
    const { id: projectId } = await props.params;

    const viewerResult = await requireViewerOrUnauthorized();
    if (viewerResult instanceof NextResponse) return viewerResult;
    const { supabase, user } = viewerResult;

    const adapter = new SupabaseAdapter(supabase, user.id);

    // getTasks(projectId) verifies the viewer has access to the project and
    // returns [] when they don't; the sections/goals reads run through the
    // RLS-scoped viewer client, so they cannot leak another user's project.
    const [tasks, sectionsResult, goalsResult] = await Promise.all([
      adapter.getTasks(projectId),
      supabase
        .from("sections")
        .select("*")
        .eq("project_id", projectId)
        .is("deleted_at", null)
        .order("todoist_order", { ascending: true })
        .order("created_at", { ascending: true }),
      supabase
        .from("goals")
        .select("*")
        .eq("project_id", projectId)
        .is("deleted_at", null)
        .order("order_index", { ascending: true })
        .order("created_at", { ascending: true }),
    ]);

    const sections = (sectionsResult.data || []).map(toSectionResponse);
    const goals = (goalsResult.data || []).map(toGoalResponse);

    return NextResponse.json({ projectId, tasks, sections, goals });
  } catch (error) {
    console.error("Failed to load project view:", error);
    return NextResponse.json(
      { error: "Failed to load project view" },
      { status: 500 },
    );
  }
}
