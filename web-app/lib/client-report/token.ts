import { createHash, randomBytes } from "crypto";

/** 32 random bytes, URL-safe (43 chars of base64url). Shown to the owner once. */
export function generateReportToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Only this hash is stored. Lowercase hex SHA-256. */
export function hashReportToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Cheap shape check so junk never reaches the database. */
export function isWellFormedReportToken(token: unknown): token is string {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);
}

export interface ReportLinkRow {
  id: string;
  project_id: string;
  expires_at: string | null;
  revoked_at: string | null;
  created_by: string | null;
  access_mode: AccessMode;
  allowed_emails: string[];
  /** Server-only. Never serialized to any response. */
  passcode_hash: string | null;
  passcode_version: number;
  passcode_failures: number;
  passcode_locked_until: string | null;
}

export type AccessMode = "members" | "emails" | "passcode" | "public";
export const ACCESS_MODES: readonly AccessMode[] = ["members", "emails", "passcode", "public"];
export function normalizeAccessMode(value: unknown): AccessMode {
  // Anything unexpected fails closed to the most restrictive mode.
  return typeof value === "string" && (ACCESS_MODES as readonly string[]).includes(value)
    ? (value as AccessMode)
    : "members";
}

export function isReportLinkActive(row: ReportLinkRow, now: Date = new Date()): boolean {
  if (row.revoked_at) return false;
  if (row.expires_at) {
    const t = new Date(row.expires_at).getTime();
    // An unparseable expiry fails closed.
    if (Number.isNaN(t) || t <= now.getTime()) return false;
  }
  return true;
}

type Client = any; // supabase-js service-role client

/**
 * Resolve a raw token to its active link row, or null. Invalid shape, unknown
 * hash, revoked and expired all return the same null, so the caller cannot
 * tell them apart. The only data-dependent step is the single indexed hash
 * lookup. Throws only on infrastructure errors.
 */
export async function resolveReportLink(
  admin: Client,
  token: unknown,
  now: Date = new Date(),
): Promise<ReportLinkRow | null> {
  // Always hash and query, even for malformed input, so every request does
  // the same work.
  const candidate = typeof token === "string" ? token.slice(0, 256) : "";
  const hash = hashReportToken(candidate);
  const { data, error } = await admin
    .from("project_report_links")
    .select(
      "id,project_id,expires_at,revoked_at,created_by,access_mode,allowed_emails,passcode_hash,passcode_version,passcode_failures,passcode_locked_until",
    )
    .eq("token_hash", hash)
    .maybeSingle();
  if (error) throw new Error("report link lookup failed");
  if (!isWellFormedReportToken(token)) return null;
  if (!data) return null;
  const row: ReportLinkRow = {
    id: data.id,
    project_id: data.project_id,
    expires_at: data.expires_at ?? null,
    revoked_at: data.revoked_at ?? null,
    created_by: data.created_by ?? null,
    access_mode: normalizeAccessMode(data.access_mode),
    allowed_emails: Array.isArray(data.allowed_emails) ? data.allowed_emails.map((e: unknown) => String(e).toLowerCase()) : [],
    passcode_hash: data.passcode_hash ?? null,
    passcode_version: Number(data.passcode_version ?? 0),
    passcode_failures: Number(data.passcode_failures ?? 0),
    passcode_locked_until: data.passcode_locked_until ?? null,
  };
  return isReportLinkActive(row, now) ? row : null;
}
