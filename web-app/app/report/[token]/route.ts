import { getAdminClient } from "@/lib/supabase/admin";
import { resolveReportLink } from "@/lib/client-report/token";
import { loadClientReport } from "@/lib/client-report/build";
import { userCanReadThread } from "@/lib/email-inbox/server";
import { renderReportHtml } from "@/lib/client-report/render";
import { notFoundResponse } from "@/lib/client-report/not-found";
import { clientIpFromHeaders } from "@/lib/client-report/client-ip";
import { checkTokenRateLimit, rateLimitKey } from "@/lib/api/rate-limit";
import { REPORT_HEADERS } from "@/lib/client-report/headers";

/**
 * Public, read-only Client Report: GET /report/<token>.
 *
 * A route handler (not a page) on purpose: it renders a complete standalone
 * HTML document, so it is never wrapped by the app's root layout (no auth
 * provider, nav, sidebar, data loaders or client JS) and it owns every
 * response header. It exports GET only - there is no write path reachable
 * through a report token.
 */
export const dynamic = "force-dynamic";

// One identical 404 for invalid, malformed, unknown, expired, revoked.
const notFound = () => notFoundResponse();

// Per-IP, per-instance sliding window (same limiter helper as MCP/mobile).
const RATE = { max: 30, windowMs: 60_000 };


export async function GET(
  request: Request,
  props: { params: Promise<{ token: string }> },
): Promise<Response> {
  // No identifiable IP: skip per-IP limiting (a shared bucket could lock out everyone).
  const ip = clientIpFromHeaders(request.headers);
  const limit = ip
    ? checkTokenRateLimit(rateLimitKey("client-report", ip), RATE)
    : { allowed: true, retryAfterMs: 0 };
  if (!limit.allowed) {
    return notFoundResponse({
      status: 429,
      headers: { "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)) },
    });
  }
  try {
    const { token } = await props.params;
    const admin = getAdminClient();
    const link = await resolveReportLink(admin, token);
    if (!link) return notFound();

    const report = await loadClientReport(admin, link.project_id, {
      createdBy: link.created_by,
      canReadThread: userCanReadThread,
    });
    if (!report) return notFound();

    // Best-effort bookkeeping; never blocks or fails the page.
    void Promise.resolve(
      admin
        .from("project_report_links")
        .update({ last_viewed_at: new Date().toISOString() })
        .eq("id", link.id),
    ).catch(() => undefined);

    return new Response(renderReportHtml(report), {
      status: 200,
      headers: REPORT_HEADERS,
    });
  } catch (error) {
    console.error("Client report failed:", error instanceof Error ? error.message : "unknown");
    return notFoundResponse({ status: 503 });
  }
}
