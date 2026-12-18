import { createHmac, timingSafeEqual } from "crypto";
import type { ReportViewer } from "./access";

/**
 * CSRF protection for the report's one mutation (approval toggles).
 *
 * The token is HMAC-SHA256(server secret, "report-approve:<link id>:<viewer>"),
 * so it is bound to this link AND this signed-in viewer: a token copied from
 * one page is useless on another link or for another person. It is emitted in
 * the GET page's hidden form field and re-checked on POST. (A same-origin
 * Origin/Referer check runs as well; see sameOrigin.)
 *
 * The secret is the app's existing server-only secret, the same one that signs
 * AI-agent send approvals (lib/ai-agent/approval.ts): AGENT_APPROVAL_SECRET,
 * else SUPABASE_SERVICE_ROLE_KEY (always present in production). With neither
 * set there is no secret and no token can be minted or accepted (fail closed).
 */
function secret(): string | null {
  return process.env.AGENT_APPROVAL_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || null;
}

/** Stable identity of the viewer for binding: Forge profile id, else verified email. */
export function viewerKey(viewer: ReportViewer | null): string | null {
  if (!viewer) return null;
  if (viewer.userId) return `u:${viewer.userId}`;
  if (viewer.verifiedEmail) return `e:${viewer.verifiedEmail.toLowerCase()}`;
  return null;
}

export function mintApprovalCsrf(linkId: string, viewer: ReportViewer | null): string | null {
  const key = viewerKey(viewer);
  const s = secret();
  if (!key || !s) return null;
  return createHmac("sha256", s).update(`report-approve:${linkId}:${key}`, "utf8").digest("hex");
}

export function verifyApprovalCsrf(linkId: string, viewer: ReportViewer | null, presented: unknown): boolean {
  const expected = mintApprovalCsrf(linkId, viewer);
  if (!expected || typeof presented !== "string" || presented.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(presented));
}

/**
 * True only when the request provably came from this site: Origin (else
 * Referer) must match this host. Neither header present = rejected.
 */
export function sameOrigin(request: Request): boolean {
  if (request.headers.get("sec-fetch-site") === "cross-site") return false;
  const hosts = new Set<string>();
  for (const h of [request.headers.get("host"), request.headers.get("x-forwarded-host")]) {
    if (h) hosts.add(h.split(",")[0].trim().toLowerCase());
  }
  try {
    hosts.add(new URL(request.url).host.toLowerCase());
  } catch {
    /* ignore */
  }
  const source = request.headers.get("origin") ?? request.headers.get("referer");
  if (!source || source === "null") return false;
  try {
    return hosts.has(new URL(source).host.toLowerCase());
  } catch {
    return false;
  }
}
