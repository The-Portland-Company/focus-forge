import { loadClientReport } from "./build";
import { renderReportHtml, parseOpenState, openQuery, reportThemeFromPreset, type ReportTheme } from "./render";
import { notFoundResponse } from "./not-found";
import { REPORT_HEADERS } from "./headers";
import { isWellFormedReportToken, resolveReportLink } from "./token";
import { decideAccess, type ReportViewer } from "./access";
import { mintApprovalCsrf, sameOrigin, verifyApprovalCsrf, viewerKey } from "./csrf";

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

    // Approval toggles need a signed-in viewer with an identity to record, and are
    // never offered on public links. Everyone else gets a read-only view.
    let approve: { token: string; csrf: string } | null = null;
    if (link.access_mode !== "public") {
      const csrf = mintApprovalCsrf(link.id, await deps.viewer());
      if (csrf) approve = { token, csrf };
    }

    const theme = await viewerTheme(deps);

    void Promise.resolve(
      deps.admin.from("project_report_links").update({ last_viewed_at: now.toISOString() }).eq("id", link.id),
    ).catch(() => undefined);

    return new Response(renderReportHtml(report, { proof: open.proof, ask: open.ask, done: open.done, approve, theme }), { status: 200, headers: REPORT_HEADERS });
  } catch (error) {
    console.error("Client report failed:", error instanceof Error ? error.message : "unknown");
    return notFoundResponse({ status: 503 });
  }
}

/**
 * The signed-in viewer's pinned Forge theme (profiles.theme_preset, the same
 * field the Settings picker writes), or null to follow the OS. Anonymous
 * viewers and any lookup failure fall back to null; the page never fails on it.
 */
async function viewerTheme(deps: ReportDeps): Promise<ReportTheme | null> {
  try {
    const who = await deps.viewer();
    if (!who?.userId) return null;
    const { data } = await deps.admin.from("profiles").select("theme_preset").eq("id", who.userId).maybeSingle();
    return reportThemeFromPreset(data?.theme_preset);
  } catch {
    return null;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ANCHOR = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_FORM_BYTES = 2048;

/** Back to the report (optionally at a task). No body, no detail about why. */
function backToReport(token: string, anchor: string | null): Response {
  return new Response(null, {
    status: 303,
    headers: { ...SECURITY_HEADERS, Location: `/report/${token}${anchor ? `#${anchor}` : ""}` },
  });
}

/**
 * POST /report/<token>: record or clear one approval (tpc | client) on one task.
 * Guards, in order: rate limit, well-formed token, same-origin, form shape,
 * link + access decision, signed-in identity (never on public links), CSRF
 * token bound to link + viewer, task belongs to the link's project. Failures
 * redirect back to the report (or the hardened 404) and say nothing about why.
 */
export async function handleReportApprove(request: Request, token: string, deps: ReportDeps): Promise<Response> {
  const now = deps.now ?? new Date();
  if (deps.clientIp && !deps.allow(`approve:${deps.clientIp}`, 30, 60_000)) {
    return notFoundResponse({ status: 429, headers: { "Retry-After": "60" } });
  }
  try {
    if (!isWellFormedReportToken(token)) return notFoundResponse();
    if (!sameOrigin(request)) return backToReport(token, null);

    const ctype = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (ctype !== "application/x-www-form-urlencoded") return notFoundResponse();
    const raw = await request.text();
    if (raw.length > MAX_FORM_BYTES) return notFoundResponse();
    const form = new URLSearchParams(raw);
    const op = form.get("op");
    const side = form.get("side");
    const value = form.get("value");
    const taskId = form.get("task") ?? "";
    const a = form.get("a");
    if (op !== "approve" || (side !== "tpc" && side !== "client") || (value !== "0" && value !== "1") || !UUID.test(taskId)) {
      return notFoundResponse();
    }
    const anchor = a && ANCHOR.test(a) ? a : null;

    const link = await resolveReportLink(deps.admin, token, now);
    let cached: Promise<ReportViewer | null> | null = null;
    const viewer = () => (cached ??= deps.viewer());
    const decision = await decideAccess(link, { viewer, isMember: deps.isMember, now });
    if (decision === "login") return loginRedirect(token, "");
    if (decision === "notfound" || !link) return notFoundResponse();

    if (link.access_mode === "public") return backToReport(token, anchor);
    const who = await viewer();
    if (!viewerKey(who)) return backToReport(token, anchor);
    if (!verifyApprovalCsrf(link.id, who, form.get("csrf"))) return backToReport(token, anchor);

    // The task must belong to THIS link's project (and not be deleted).
    const { data: task, error: tErr } = await deps.admin
      .from("tasks")
      .select("id")
      .eq("id", taskId)
      .eq("project_id", link.project_id)
      .is("deleted_at", null)
      .maybeSingle();
    if (tErr) throw new Error("approval task lookup failed");
    if (!task) return backToReport(token, anchor);

    const email = who?.verifiedEmail ?? null;
    let name: string | null = null;
    let profileEmail: string | null = null;
    if (who?.userId) {
      try {
        const { data: p } = await deps.admin
          .from("profiles")
          .select("email,first_name,last_name,display_name")
          .eq("id", who.userId)
          .maybeSingle();
        const full = [p?.first_name, p?.last_name].filter(Boolean).join(" ").trim();
        name = (p?.display_name || full || null) as string | null;
        profileEmail = (p?.email as string | null) ?? null;
      } catch {
        /* fall back to the email below */
      }
    }
    const recordedEmail = email ?? profileEmail;
    const stamp = now.toISOString();
    const { error: wErr } = await deps.admin.from("report_task_approvals").upsert(
      {
        project_id: link.project_id,
        task_id: taskId,
        side,
        approved: value === "1",
        approved_by_user: who?.userId ?? null,
        approved_by_email: recordedEmail,
        approved_by_name: name ?? recordedEmail,
        approved_at: stamp,
        updated_at: stamp,
      },
      { onConflict: "project_id,task_id,side" },
    );
    if (wErr) throw new Error("approval write failed");
    return backToReport(token, anchor);
  } catch (error) {
    console.error("Client report approval failed:", error instanceof Error ? error.message : "unknown");
    return notFoundResponse({ status: 503 });
  }
}
