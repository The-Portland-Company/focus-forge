import type { ReportLinkRow } from "./token";

/**
 * Access control for /report/<token>. Pure decision logic; the route injects
 * the real session, membership check and clock so every branch is
 * unit-testable.
 *
 * Validity is never revealed to someone who is not already entitled to see it:
 *  - an unknown, revoked, expired or malformed token behaves exactly like a
 *    `members` link: signed-out visitors are sent to the app login, and only a
 *    signed-in visitor ever sees the (single, identical) 404;
 *  - `public` links show their page to anyone holding the link, which is the
 *    whole point of that mode (the token is a 256-bit secret, so this reveals
 *    nothing to a guesser).
 */

export interface ReportViewer {
  /** Forge profile id, or null when the TPC identity maps to no Forge profile. */
  userId: string | null;
  /** Lowercased email, only when the identity provider says it is verified. */
  verifiedEmail: string | null;
}

export type AccessDecision = "allow" | "login" | "notfound";

export interface AccessDeps {
  viewer: () => Promise<ReportViewer | null>;
  isMember: (userId: string, projectId: string) => Promise<boolean>;
  now?: Date;
}

export function emailAllowed(link: Pick<ReportLinkRow, "allowed_emails">, email: string | null): boolean {
  if (!email) return false;
  // Exact, case-insensitive. No plus-address or dot normalization.
  const e = email.trim().toLowerCase();
  return link.allowed_emails.some((a) => a.trim().toLowerCase() === e);
}

export async function decideAccess(link: ReportLinkRow | null, deps: AccessDeps): Promise<AccessDecision> {
  if (link && link.access_mode === "public") return "allow";

  const viewer = await deps.viewer();
  if (!link) return viewer ? "notfound" : "login";

  if (viewer) {
    if (link.access_mode === "emails" && emailAllowed(link, viewer.verifiedEmail)) return "allow";
    if (viewer.userId && (await deps.isMember(viewer.userId, link.project_id))) return "allow";
  }
  return viewer ? "notfound" : "login";
}
