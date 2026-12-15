import { getAdminClient } from "@/lib/supabase/admin";
import { userCanAccessProject } from "@/lib/db/project-orgs";
import { userCanReadThread } from "@/lib/email-inbox/server";
import { clientIpFromHeaders } from "@/lib/client-report/client-ip";
import { checkTokenRateLimit, rateLimitKey } from "@/lib/api/rate-limit";
import { handleReportGet } from "@/lib/client-report/handlers";
import { resolveReportViewer } from "@/lib/client-report/viewer";

/**
 * Client Report: GET /report/<token>. Access depends on the link's mode
 * (members / emails / passcode / public); see lib/client-report/access.ts.
 *
 * A route handler (not a page) on purpose: it renders a complete standalone
 * HTML document, so it is never wrapped by the app's root layout (no auth
 * provider, nav, sidebar, data loaders or client JS) and it owns every
 * response header. It exports GET only; the single mutation under /report is
 * the passcode check at /report/<token>/unlock.
 */
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  props: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await props.params;
  const admin = getAdminClient();
  return handleReportGet(request, token, {
    admin,
    viewer: resolveReportViewer,
    isMember: (userId, projectId) => userCanAccessProject(admin, userId, projectId),
    canReadThread: userCanReadThread,
    allow: (key, max, windowMs) => checkTokenRateLimit(rateLimitKey("client-report", key), { max, windowMs }).allowed,
    // No identifiable IP: skip per-IP limiting (a shared bucket could lock out everyone).
    clientIp: clientIpFromHeaders(request.headers),
  });
}
