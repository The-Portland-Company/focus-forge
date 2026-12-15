import { NextRequest, NextResponse } from "next/server";
import { requireViewerOrUnauthorized } from "@/lib/auth/require-viewer";
import { requireProjectAdmin } from "@/lib/api/authz";
import { getAdminClient } from "@/lib/supabase/admin";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// DELETE: revoke a report link (soft: sets revoked_at). Owner/manager only.
export async function DELETE(
  _request: NextRequest,
  props: { params: Promise<{ id: string; linkId: string }> },
) {
  try {
    const { id: projectId, linkId } = await props.params;
    if (!UUID_RE.test(projectId) || !UUID_RE.test(linkId)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const viewer = await requireViewerOrUnauthorized();
    if (viewer instanceof NextResponse) return viewer;
    const access = await requireProjectAdmin(viewer.supabase, viewer.user.id, projectId);
    if (!access.authorized) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { data, error } = await getAdminClient()
      .from("project_report_links")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", linkId)
      .eq("project_id", projectId)
      .is("revoked_at", null)
      .select("id")
      .maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: "Link not found" }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Failed to revoke report link:", error);
    return NextResponse.json({ error: "Failed to revoke link" }, { status: 500 });
  }
}
