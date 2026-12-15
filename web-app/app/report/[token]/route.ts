import { getAdminClient } from "@/lib/supabase/admin";
import { resolveReportLink } from "@/lib/client-report/token";
import { loadClientReport } from "@/lib/client-report/build";
import { NOT_FOUND_HTML, renderReportHtml } from "@/lib/client-report/render";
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

function notFound(): Response {
  // One identical response for invalid, malformed, unknown, expired, revoked.
  return new Response(NOT_FOUND_HTML, { status: 404, headers: REPORT_HEADERS });
}

export async function GET(
  _request: Request,
  props: { params: Promise<{ token: string }> },
): Promise<Response> {
  try {
    const { token } = await props.params;
    const admin = getAdminClient();
    const link = await resolveReportLink(admin, token);
    if (!link) return notFound();

    const report = await loadClientReport(admin, link.project_id);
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
    return new Response(NOT_FOUND_HTML, { status: 503, headers: REPORT_HEADERS });
  }
}
