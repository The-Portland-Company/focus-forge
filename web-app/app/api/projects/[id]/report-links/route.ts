import { NextRequest, NextResponse } from "next/server";
import { requireViewerOrUnauthorized } from "@/lib/auth/require-viewer";
import { requireProjectAdmin } from "@/lib/api/authz";
import { getAdminClient } from "@/lib/supabase/admin";
import { generateReportToken, hashReportToken } from "@/lib/client-report/token";

// Owner-side management of Client Report links. Authenticated (session) and
// limited to project owners/managers, verified here on the server. The table
// itself has RLS on with no policies, so it is only reachable via service role.

const MAX_ACTIVE_LINKS = 20;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toClientLink(row: any) {
  // Never includes token_hash.
  return {
    id: row.id,
    created_at: row.created_at,
    expires_at: row.expires_at,
    last_viewed_at: row.last_viewed_at,
  };
}

async function authorize(projectId: string) {
  if (!UUID_RE.test(projectId)) {
    return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  }
  const viewer = await requireViewerOrUnauthorized();
  if (viewer instanceof NextResponse) return { error: viewer };
  const { supabase, user } = viewer;
  const access = await requireProjectAdmin(supabase, user.id, projectId);
  if (!access.authorized) {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }
  return { user };
}

// GET: list active (non-revoked, non-expired) links. Tokens are never returned.
export async function GET(
  _request: NextRequest,
  props: { params: Promise<{ id: string }> },
) {
  try {
    const { id: projectId } = await props.params;
    const auth = await authorize(projectId);
    if (auth.error) return auth.error;

    const { data, error } = await getAdminClient()
      .from("project_report_links")
      .select("id,created_at,expires_at,last_viewed_at")
      .eq("project_id", projectId)
      .is("revoked_at", null)
      .order("created_at", { ascending: false });
    if (error) throw error;

    const now = Date.now();
    const links = (data ?? []).filter(
      (r: any) => !r.expires_at || new Date(r.expires_at).getTime() > now,
    );
    return NextResponse.json({ links: links.map(toClientLink) });
  } catch (error) {
    console.error("Failed to list report links:", error);
    return NextResponse.json({ error: "Failed to list links" }, { status: 500 });
  }
}

// POST: create a link. The raw token is returned ONCE and never stored.
export async function POST(
  request: NextRequest,
  props: { params: Promise<{ id: string }> },
) {
  try {
    const { id: projectId } = await props.params;
    const auth = await authorize(projectId);
    if (auth.error) return auth.error;

    const body = await request.json().catch(() => ({}));
    const days = Number(body?.expires_in_days);
    const expiresAt =
      Number.isFinite(days) && days >= 1 && days <= 365
        ? new Date(Date.now() + Math.floor(days) * 86_400_000).toISOString()
        : null;

    const admin = getAdminClient();
    const { count } = await admin
      .from("project_report_links")
      .select("id", { count: "exact", head: true })
      .eq("project_id", projectId)
      .is("revoked_at", null);
    if ((count ?? 0) >= MAX_ACTIVE_LINKS) {
      return NextResponse.json(
        { error: "Too many active report links. Revoke one first." },
        { status: 409 },
      );
    }

    const token = generateReportToken();
    const { data, error } = await admin
      .from("project_report_links")
      .insert({
        project_id: projectId,
        token_hash: hashReportToken(token),
        created_by: auth.user!.id,
        expires_at: expiresAt,
      })
      .select("id,created_at,expires_at,last_viewed_at")
      .single();
    if (error || !data) throw error ?? new Error("insert failed");

    return NextResponse.json(
      { link: toClientLink(data), token, path: `/report/${token}` },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("Failed to create report link:", error);
    return NextResponse.json({ error: "Failed to create link" }, { status: 500 });
  }
}
