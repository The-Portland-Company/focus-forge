import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "crypto";
import type { ReportLinkRow } from "./token";

/**
 * Access control for /report/<token>. Pure decision logic plus the signed
 * cookie / form-token helpers; the route injects the real session, membership
 * check and clock so every branch is unit-testable.
 *
 * Validity is never revealed to someone who is not already entitled to see it:
 *  - an unknown, revoked, expired or malformed token behaves exactly like a
 *    `members` link: signed-out visitors are sent to the app login, and only a
 *    signed-in visitor ever sees the (single, identical) 404;
 *  - `public` and `passcode` links show their page/form to anyone holding the
 *    link, which is the whole point of those modes (the token is a 256-bit
 *    secret, so this reveals nothing to a guesser).
 */

export interface ReportViewer {
  /** Forge profile id, or null when the TPC identity maps to no Forge profile. */
  userId: string | null;
  /** Lowercased email, only when the identity provider says it is verified. */
  verifiedEmail: string | null;
}

/**
 * "choice": passcode link that also lists emails, visitor signed out: one page with
 * sign-in first and the passcode form below. "passcode-noaccess": the same link,
 * visitor signed in but not entitled: passcode form plus a neutral no-access line.
 */
export type AccessDecision = "allow" | "login" | "notfound" | "passcode" | "choice" | "passcode-noaccess";

export interface AccessDeps {
  viewer: () => Promise<ReportViewer | null>;
  isMember: (userId: string, projectId: string) => Promise<boolean>;
  /** Raw value of the unlock cookie, if any. */
  unlockCookie?: string | null;
  now?: Date;
}

export function emailAllowed(link: Pick<ReportLinkRow, "allowed_emails">, email: string | null): boolean {
  if (!email) return false;
  // Exact, case-insensitive. No plus-address or dot normalization.
  const e = email.trim().toLowerCase();
  return link.allowed_emails.some((a) => a.trim().toLowerCase() === e);
}

export async function decideAccess(link: ReportLinkRow | null, deps: AccessDeps): Promise<AccessDecision> {
  const now = deps.now ?? new Date();
  if (link && link.access_mode === "public") return "allow";
  if (link && link.access_mode === "passcode" && isUnlockCookieValid(deps.unlockCookie, link, now)) return "allow";

  const viewer = await deps.viewer();
  if (!link) return viewer ? "notfound" : "login";

  if (viewer) {
    if (link.access_mode === "emails" || link.access_mode === "passcode") {
      if (emailAllowed(link, viewer.verifiedEmail)) return "allow";
    }
    if (viewer.userId && (await deps.isMember(viewer.userId, link.project_id))) return "allow";
  }
  if (link.access_mode === "passcode") {
    if (link.allowed_emails.length === 0) return "passcode";
    return viewer ? "passcode-noaccess" : "choice";
  }
  return viewer ? "notfound" : "login";
}

// ---- secrets, cookies, form tokens ---------------------------------------

/**
 * Signing key: a dedicated REPORT_SIGNING_SECRET when set, else an HKDF-derived
 * key from the service-role key with a fixed context label. With neither, it
 * throws, so every signing/verifying path fails closed (503).
 */
function secret(): Buffer {
  const dedicated = process.env.REPORT_SIGNING_SECRET;
  const ikm = dedicated && dedicated.length >= 16 ? dedicated : process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!ikm) throw new Error("report signing secret unavailable");
  return Buffer.from(
    hkdfSync("sha256", ikm, "focus-forge:client-report", dedicated && ikm === dedicated ? "report-signing:dedicated:v1" : "report-signing:derived:v1", 32),
  );
}

function sign(...parts: Array<string | number>): string {
  return createHmac("sha256", secret()).update(parts.join("|")).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const UNLOCK_COOKIE = "ff_report_unlock";
export const NONCE_COOKIE = "ff_report_nonce";
export const UNLOCK_TTL_S = 12 * 60 * 60;
export const FORM_TTL_S = 30 * 60;

/** Cookie value: <linkId>.<passcodeVersion>.<expEpochSec>.<hmac>. Bound to link and passcode version. */
export function makeUnlockCookieValue(link: Pick<ReportLinkRow, "id" | "passcode_version">, now: Date = new Date()): string {
  const exp = Math.floor(now.getTime() / 1000) + UNLOCK_TTL_S;
  return `${link.id}.${link.passcode_version}.${exp}.${sign("unlock", link.id, link.passcode_version, exp)}`;
}

export function isUnlockCookieValid(
  value: string | null | undefined,
  link: Pick<ReportLinkRow, "id" | "passcode_version">,
  now: Date = new Date(),
): boolean {
  if (!value || value.length > 300) return false;
  const parts = value.split(".");
  if (parts.length !== 4) return false;
  const [id, ver, expRaw, mac] = parts;
  const exp = Number(expRaw);
  if (id !== link.id || ver !== String(link.passcode_version)) return false;
  if (!Number.isInteger(exp) || exp * 1000 <= now.getTime()) return false;
  return safeEqual(mac, sign("unlock", id, ver, exp));
}

/** Set-Cookie strings are scoped to this one report's path. */
export function unlockSetCookie(token: string, value: string): string {
  return `${UNLOCK_COOKIE}=${value}; Path=/report/${token}; Max-Age=${UNLOCK_TTL_S}; HttpOnly; Secure; SameSite=Lax`;
}

export function nonceSetCookie(token: string, nonce: string): string {
  return `${NONCE_COOKIE}=${nonce}; Path=/report/${token}; Max-Age=${FORM_TTL_S}; HttpOnly; Secure; SameSite=Strict`;
}

/** A form token bound to this link token and to a per-browser nonce cookie. */
export function makeFormToken(tokenHash: string, now: Date = new Date()): { formToken: string; nonce: string } {
  const nonce = randomBytes(16).toString("base64url");
  const exp = Math.floor(now.getTime() / 1000) + FORM_TTL_S;
  return { nonce, formToken: `${exp}.${nonce}.${sign("form", tokenHash, exp, nonce)}` };
}

export function isFormTokenValid(
  formToken: unknown,
  nonceCookie: string | null | undefined,
  tokenHash: string,
  now: Date = new Date(),
): boolean {
  if (typeof formToken !== "string" || formToken.length > 200 || !nonceCookie) return false;
  const parts = formToken.split(".");
  if (parts.length !== 3) return false;
  const [expRaw, nonce, mac] = parts;
  const exp = Number(expRaw);
  if (!Number.isInteger(exp) || exp * 1000 <= now.getTime()) return false;
  if (!safeEqual(nonce, nonceCookie)) return false;
  return safeEqual(mac, sign("form", tokenHash, exp, nonce));
}

/**
 * Same-origin check for the one POST. Origin is authoritative; Referer is used
 * only when Origin is absent; with neither the request is refused.
 */
export function isSameOriginPost(headers: Headers): boolean {
  const host = (headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0].trim().toLowerCase();
  if (!host) return false;
  const source = headers.get("origin") ?? headers.get("referer");
  if (!source || source === "null") return false;
  try {
    return new URL(source).host.toLowerCase() === host;
  } catch {
    return false;
  }
}

// ---- passcode attempt policy ----------------------------------------------
// Enforced atomically in the database (see the report_link_* functions in
// 20261216000000_report_link_access.sql): 10 attempts per 15 minutes per link,
// then from the 5th consecutive failure a lock of 1,2,4,8 minutes capped at 15.
// A lock is never extended by further attempts; setting a new passcode clears it.

export const MIN_PASSCODE_LENGTH = 8;
export const MAX_PASSCODE_LENGTH = 200;
