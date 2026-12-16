import { loadClientReport } from "./build";
import { renderReportHtml, renderPasscodeHtml, parseOpenState, openQuery } from "./render";
import { notFoundResponse } from "./not-found";
import { REPORT_HEADERS, PASSCODE_HEADERS } from "./headers";
import { hashReportToken, isWellFormedReportToken, resolveReportLink, type ReportLinkRow } from "./token";
import {
  NONCE_COOKIE,
  UNLOCK_COOKIE,
  decideAccess,
  isFormTokenValid,
  isSameOriginPost,
  makeFormToken,
  makeUnlockCookieValue,
  nonceSetCookie,
  unlockSetCookie,
  MAX_PASSCODE_LENGTH,
  type ReportViewer,
} from "./access";
import { hashPasscode, verifyPasscode } from "@/lib/project-share";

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

export function cookieFrom(headers: Headers, name: string): string | null {
  const raw = headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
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

function passcodeForm(token: string, failed: boolean, status: number, now: Date, query = "", extra: { signInHref?: string; noAccess?: boolean } = {}): Response {
  const { formToken, nonce } = makeFormToken(hashReportToken(token), now);
  const headers = new Headers(PASSCODE_HEADERS);
  headers.append("Set-Cookie", nonceSetCookie(token, nonce));
  return new Response(
    renderPasscodeHtml({ action: `/report/${token}/unlock${query}`, formToken, failed, ...extra }),
    { status, headers },
  );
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
      unlockCookie: cookieFrom(request.headers, UNLOCK_COOKIE),
      now,
    });
    const open = parseOpenState(new URL(request.url).searchParams);
    const query = openQuery(open);
    if (decision === "login") return loginRedirect(token, query);
    if (decision === "notfound" || !link) return notFoundResponse();
    if (decision === "passcode") return passcodeForm(token, false, 200, now, query);
    if (decision === "choice") return passcodeForm(token, false, 200, now, query, { signInHref: loginPath(token, query) });
    if (decision === "passcode-noaccess") return passcodeForm(token, false, 200, now, query, { noAccess: true });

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

let dummyHash: string | null = null;
function dummy(): string {
  return (dummyHash ??= hashPasscode("not-a-real-passcode"));
}

/**
 * POST /report/<token>/unlock. Does exactly one thing: verify a passcode and,
 * on success, set the unlock cookie and redirect to the report. A wrong
 * passcode, a locked link, an unknown/revoked/expired link and a link that is
 * not in passcode mode all produce the same response and do the same work.
 */
export type UnlockDeps = Pick<ReportDeps, "admin" | "allow" | "clientIp" | "now">;

export async function handleUnlockPost(request: Request, token: string, deps: UnlockDeps): Promise<Response> {
  const now = deps.now ?? new Date();
  try {
    if (!isWellFormedReportToken(token)) return notFoundResponse();

    // 1. CSRF: same origin + signed form token bound to this link and to a
    // per-browser nonce cookie (SameSite=Strict, so a cross-site POST has none).
    if (!isSameOriginPost(request.headers)) return notFoundResponse({ status: 403 });
    const type = (request.headers.get("content-type") ?? "").toLowerCase();
    if (!type.startsWith("application/x-www-form-urlencoded")) return notFoundResponse({ status: 403 });
    const raw = await request.text();
    if (raw.length > 2000) return notFoundResponse({ status: 413 });
    const form = new URLSearchParams(raw);
    const tokenHash = hashReportToken(token);
    if (!isFormTokenValid(form.get("ft"), cookieFrom(request.headers, NONCE_COOKIE), tokenHash, now)) {
      return notFoundResponse({ status: 403 });
    }

    // 2. Attempt limits that do not depend on the link: per IP, and per IP+link.
    if (deps.clientIp) {
      if (!deps.allow(`unlock-ip:${deps.clientIp}`, 15, 60_000)) {
        return notFoundResponse({ status: 429, headers: { "Retry-After": "60" } });
      }
      if (!deps.allow(`unlock-link:${deps.clientIp}:${tokenHash.slice(0, 16)}`, 8, 10 * 60_000)) {
        return notFoundResponse({ status: 429, headers: { "Retry-After": "600" } });
      }
    }

    const passcode = (form.get("passcode") ?? "").slice(0, MAX_PASSCODE_LENGTH + 1);
    const link: ReportLinkRow | null = await resolveReportLink(deps.admin, token, now);
    const candidate = !!link && link.access_mode === "passcode" && !!link.passcode_hash;
    const NIL = "00000000-0000-0000-0000-000000000000";

    // Reserve one attempt atomically in the database (row lock): per-link window,
    // independent of any IP, so parallel guesses cannot out-run it. Unknown,
    // revoked and non-passcode links make the same call against a nil id.
    const { data: slot, error: slotErr } = await deps.admin.rpc("report_link_begin_attempt", {
      p_link_id: candidate ? link!.id : NIL,
    });
    if (slotErr) throw new Error("attempt reservation failed");
    const reserved = candidate && Array.isArray(slot) && slot[0]?.allowed === true;

    // Always spend one scrypt, against a dummy hash when there is nothing real to check.
    const usable = reserved && passcode.length <= MAX_PASSCODE_LENGTH;
    const ok = verifyPasscode(passcode.slice(0, MAX_PASSCODE_LENGTH), usable ? link!.passcode_hash! : dummy()) && usable;

    if (!ok) {
      // Always the same write; only a reserved, real attempt touches a real row.
      const { error } = await deps.admin.rpc("report_link_register_failure", { p_link_id: reserved ? link!.id : NIL });
      if (error) throw new Error("failure registration failed");
      return passcodeForm(token, true, 401, now, openQuery(parseOpenState(new URL(request.url).searchParams)));
    }

    const { error: clearErr } = await deps.admin.rpc("report_link_clear_attempts", { p_link_id: link!.id });
    if (clearErr) throw new Error("attempt reset failed");
    const headers = new Headers({ ...SECURITY_HEADERS, Location: `/report/${token}${openQuery(parseOpenState(new URL(request.url).searchParams))}` });
    headers.append("Set-Cookie", unlockSetCookie(token, makeUnlockCookieValue(link!, now)));
    return new Response(null, { status: 303, headers });
  } catch (error) {
    console.error("Client report unlock failed:", error instanceof Error ? error.message : "unknown");
    return notFoundResponse({ status: 503 });
  }
}
