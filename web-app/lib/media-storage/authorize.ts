import { NextResponse } from "next/server";
import { getViewer } from "@/lib/auth/tpc-session";
import { resolveLocalUser, scopedSupabaseClient } from "@/lib/auth/local-identity";
import { requireOrgAdmin } from "@/lib/api/authz";

/** Org admin/owner gate shared by the media-storage routes. */
export async function authorizeOrgAdmin(
  organizationId: string,
): Promise<{ errorResponse?: NextResponse; userId?: string }> {
  const viewer = await getViewer();
  const localUser = viewer ? await resolveLocalUser(viewer) : null;
  if (!localUser) {
    return {
      errorResponse: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }
  const supabase = scopedSupabaseClient(localUser.id);
  const authz = await requireOrgAdmin(supabase, localUser.id, organizationId);
  if (!authz.authorized) {
    return {
      errorResponse: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    };
  }
  return { userId: localUser.id };
}
