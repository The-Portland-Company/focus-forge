import { NextRequest, NextResponse } from "next/server";
import { requireViewerOrUnauthorized } from "@/lib/auth/require-viewer";
import { requireProjectAdmin } from "@/lib/api/authz";
import { getAdminClient } from "@/lib/supabase/admin";
import { normalizeAccessMode } from "@/lib/client-report/token";
import { parseAccessSettings, planAccessUpdate } from "@/lib/client-report/settings";
import { hashPasscode } from "@/lib/project-share";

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

// PATCH: change who may open the link (mode, allowed emails, passcode). Owner/manager
// only, verified here. The passcode is write-only: it is hashed (scrypt, salted) and
// can never be read back. Any mode or passcode change bumps passcode_version, which
// invalidates every unlock cookie issued earlier.
export async function PATCH(
  request: NextRequest,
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

    const parsed = parseAccessSettings(await request.json().catch(() => ({})));
    if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });

    const admin = getAdminClient();
    const { data: current, error: cErr } = await admin
      .from("project_report_links")
      .select("access_mode,passcode_hash,passcode_version")
      .eq("id", linkId)
      .eq("project_id", projectId)
      .is("revoked_at", null)
      .maybeSingle();
    if (cErr) throw cErr;
    if (!current) return NextResponse.json({ error: "Link not found" }, { status: 404 });

    const plan = planAccessUpdate(
      parsed.value,
      {
        access_mode: normalizeAccessMode(current.access_mode),
        passcode_hash: current.passcode_hash ?? null,
        passcode_version: Number(current.passcode_version ?? 0),
      },
      hashPasscode,
    );
    if ("error" in plan) return NextResponse.json({ error: plan.error }, { status: 400 });

    const { data, error } = await admin
      .from("project_report_links")
      .update(plan.patch)
      .eq("id", linkId)
      .eq("project_id", projectId)
      .is("revoked_at", null)
      .select("id,created_at,expires_at,last_viewed_at,access_mode,allowed_emails,passcode_hash")
      .maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: "Link not found" }, { status: 404 });
    return NextResponse.json({
      link: {
        id: data.id,
        created_at: data.created_at,
        expires_at: data.expires_at,
        last_viewed_at: data.last_viewed_at,
        access_mode: normalizeAccessMode(data.access_mode),
        allowed_emails: data.allowed_emails ?? [],
        has_passcode: !!data.passcode_hash,
      },
    });
  } catch (error) {
    console.error("Failed to update report link:", error);
    return NextResponse.json({ error: "Failed to update link" }, { status: 500 });
  }
}
