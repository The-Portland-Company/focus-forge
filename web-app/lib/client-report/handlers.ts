import { loadClientReport } from "./build";
import { renderReportHtml, parseOpenState, openQuery } from "./render";
import { notFoundResponse } from "./not-found";
import { REPORT_HEADERS } from "./headers";
import { isWellFormedReportToken, resolveReportLink } from "./token";
import { decideAccess, type ReportViewer } from "./access";

type Client = any; // service-role client

export interface ReportDeps {
  admin: Client;
  viewer: () => Promise<ReportViewer | null>;
  isMember: (userId: string, projectId: string) => Promise<boolean>;
  canReadThread: (userId: string, threadId: string) => Promise<boolean>;
  /** Per-key sliding window. Returns false when the caller is over the limit. */
  allow: (key: string, max: number, windowMs: number) => boolean;
  clientIp: string | null;
  now?: Date;
}

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};

/** The sign-in path; carries only a same-origin return path. */
function loginPath(token: string, query: string): string {
  // `query` is rebuilt from validated parts by openQuery, never copied from the request.
  const next = isWellFormedReportToken(token) ? `/report/${token}${query}` : "/";
  return `/auth/login?next=${encodeURIComponent(next)}`;
}

/** Sign-in redirect. No body, no detail. */
function loginRedirect(token: string, query: string): Response {
  return new Response(null, { status: 303, headers: { ...SECURITY_HEADERS, Location: loginPath(token, query) } });
}

export async function handleReportGet(request: Request, token: string, deps: ReportDeps): Promise<Response> {
  const now = deps.now ?? new Date();
  if (deps.clientIp && !deps.allow(`get:${deps.clientIp}`, 30, 60_000)) {
    return notFoundResponse({ status: 429, headers: { "Retry-After": "60" } });
  }
  try {
    const link = await resolveReportLink(deps.admin, token, now);
    const decision = await decideAccess(link, {
      viewer: deps.viewer,
      isMember: deps.isMember,
      now,
    });
    const open = parseOpenState(new URL(request.url).searchParams);
    const query = openQuery(open);
    if (decision === "login") return loginRedirect(token, query);
    if (decision === "notfound" || !link) return notFoundResponse();

    const report = await loadClientReport(deps.admin, link.project_id, {
      createdBy: link.created_by,
      canReadThread: deps.canReadThread,
      // Scrubbing (addresses, phone numbers, signatures) applies to public links only.
      scrub: link.access_mode === "public",
      now,
    });
    if (!report) return notFoundResponse();

    void Promise.resolve(
      deps.admin.from("project_report_links").update({ last_viewed_at: now.toISOString() }).eq("id", link.id),
    ).catch(() => undefined);

    return new Response(renderReportHtml(report, { proof: open.proof, ask: open.ask, done: open.done }), { status: 200, headers: REPORT_HEADERS });
  } catch (error) {
    console.error("Client report failed:", error instanceof Error ? error.message : "unknown");
    return notFoundResponse({ status: 503 });
  }
}
