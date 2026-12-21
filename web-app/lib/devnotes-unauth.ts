import {
  parseDevnotesMetaObject,
  isUnauthenticatedMeta,
  UNAUTHENTICATED_LABEL,
} from "@/lib/devnotes-unauth-shared";

export { UNAUTHENTICATED_LABEL, isUnauthenticatedMeta };

/**
 * ---------------------------------------------------------------------------
 * UNAUTHENTICATED-SUBMISSION CONTRACT (for Workstream E / VarCentral)
 * ---------------------------------------------------------------------------
 * A DevNote is created by POST /api/mobile/tasks, always by a SERVER holding a
 * Forge credential (PAT or TPC client token), never by the end user's browser.
 * The end user is "authenticated" only if the submitting server vouches for a
 * verified human identity. Forge decides, server-side:
 *
 *   unauthenticated = true  when the request carries the header
 *       X-DevNotes-Reporter-Auth: anonymous
 *     OR the DevNotes meta token has no non-empty `creator_email`
 *       (fail closed: no stamped reporter identity => unauthenticated).
 *
 *   unauthenticated = false only when there is NO such header AND the meta
 *   carries a `creator_email` that the submitting app stamped from a verified
 *   user session.
 *
 * So E's public (anonymous) endpoint MUST send `X-DevNotes-Reporter-Auth:
 * anonymous` and must not stamp creator_email from unverified input. The
 * authenticated in-app path sends no such header and stamps creator_email from
 * the verified session. Any `unauthenticated` / `unauthenticated_cleared_*`
 * field inside the client-supplied meta is IGNORED and rewritten by Forge; the
 * request body can never set or clear the flag.
 *
 * Flag representation: meta.unauthenticated === true (see -shared). A human
 * clears it with PATCH /api/mobile/tasks/:id {"clear_unauthenticated_flag":
 * true} using a Supabase user session JWT, or PUT /api/tasks/:id
 * {"clearUnauthenticatedFlag": true} from the web session. PATs, TPC tokens
 * (agent/MCP) can never clear it.
 */
export const UNAUTH_HEADER = "x-devnotes-reporter-auth";
export const UNAUTH_HEADER_VALUE = "anonymous";

const TOKEN_RE = /\[DEVNOTES_META:[^\]]+\]/;

export function encodeDevnotesMeta(meta: Record<string, unknown>): string {
  return `[DEVNOTES_META:${Buffer.from(JSON.stringify(meta), "utf8").toString("base64")}]`;
}

/** Decide whether a create request is an unauthenticated submission. */
export function deriveUnauthenticated(input: {
  headers: { get(name: string): string | null };
  metaToken?: string | null;
}): boolean {
  const header = input.headers.get(UNAUTH_HEADER);
  if (header && header.trim().toLowerCase() === UNAUTH_HEADER_VALUE) return true;
  const meta = parseDevnotesMetaObject(input.metaToken);
  const email = meta?.creator_email;
  return !(typeof email === "string" && email.trim());
}

const FLAG_KEYS = [
  "unauthenticated",
  "unauthenticated_cleared_at",
  "unauthenticated_cleared_by",
] as const;

/**
 * Rewrite a meta token so the flag fields reflect the server's decision and
 * nothing the client sent. `prior` supplies preserved audit fields on update.
 * Returns the token unchanged when it is not decodable (nothing to stamp).
 */
export function stampUnauthenticated(
  token: string | null | undefined,
  flagged: boolean,
  prior?: Record<string, unknown> | null,
): string | null {
  if (!token) return token ?? null;
  const meta = parseDevnotesMetaObject(token);
  if (!meta) return token;
  for (const k of FLAG_KEYS) delete meta[k];
  if (flagged) meta.unauthenticated = true;
  else if (prior) {
    if (prior.unauthenticated_cleared_at)
      meta.unauthenticated_cleared_at = prior.unauthenticated_cleared_at;
    if (prior.unauthenticated_cleared_by)
      meta.unauthenticated_cleared_by = prior.unauthenticated_cleared_by;
  }
  return token.replace(TOKEN_RE, encodeDevnotesMeta(meta));
}

/**
 * Meta token to persist when a client rewrites devnotes_meta on an existing
 * task: the flag state is carried over from the stored task, never from input.
 */
export function reconcileMetaOnUpdate(
  incoming: string | null | undefined,
  existingMeta: string | null | undefined,
): string | null | undefined {
  if (incoming === undefined) return undefined;
  const prior = parseDevnotesMetaObject(existingMeta);
  // A flagged task's meta cannot be wiped (or replaced by junk) to drop the flag.
  if (prior?.unauthenticated === true && !parseDevnotesMetaObject(incoming)) {
    return existingMeta;
  }
  return stampUnauthenticated(incoming, prior?.unauthenticated === true, prior);
}

/** Return `existingMeta` with the flag removed and an audit trail added. */
export function clearUnauthenticatedFlag(
  existingMeta: string,
  clearedBy: string,
  now: Date = new Date(),
): string {
  const meta = parseDevnotesMetaObject(existingMeta);
  if (!meta) return existingMeta;
  delete meta.unauthenticated;
  meta.unauthenticated_cleared_at = now.toISOString();
  meta.unauthenticated_cleared_by = clearedBy;
  return existingMeta.replace(TOKEN_RE, encodeDevnotesMeta(meta));
}

export const COMPLETION_BLOCKED_CODE = "unauthenticated_report_requires_review";
export const COMPLETION_BLOCKED_MESSAGE =
  `This task is flagged "${UNAUTHENTICATED_LABEL}". A signed-in human must clear the flag before it can be completed.`;

/**
 * True when the update would mark the task completed while it is still
 * flagged. `existingMeta` is the stored devnotes_meta. Clearing the flag and
 * completing must be two separate requests.
 */
export function completionBlocked(input: {
  completing: boolean;
  existingMeta?: string | null;
}): boolean {
  return input.completing && isUnauthenticatedMeta(input.existingMeta);
}

/**
 * Whether an authenticated caller counts as a human who may clear the flag.
 * `authKind` comes from lib/mobile/api.ts: "jwt" (Supabase user session) and
 * "cookie" (web session) are human. "pat" and "tpc" are agent-capable and are
 * human only when the TPC client id is listed in FORGE_HUMAN_TPC_CLIENT_IDS
 * (comma separated, e.g. the first-party mobile app). Default: not human.
 */
export function isHumanActor(auth: {
  authKind?: string;
  tpcClientId?: string | null;
}): boolean {
  if (auth.authKind === "jwt" || auth.authKind === "cookie") return true;
  if (auth.authKind === "tpc" && auth.tpcClientId) {
    const allowed = (process.env.FORGE_HUMAN_TPC_CLIENT_IDS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return allowed.includes(auth.tpcClientId);
  }
  return false;
}

/** Thrown by the task adapter when a flagged task is marked completed. */
export class UnauthenticatedCompletionBlockedError extends Error {
  readonly code = COMPLETION_BLOCKED_CODE;
  constructor() {
    super(COMPLETION_BLOCKED_MESSAGE);
    this.name = "UnauthenticatedCompletionBlockedError";
  }
}

export function isCompletionBlockedError(
  error: unknown,
): error is UnauthenticatedCompletionBlockedError {
  return (
    error instanceof UnauthenticatedCompletionBlockedError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === COMPLETION_BLOCKED_CODE)
  );
}

/**
 * Fail-closed guard for write paths that bypass the task adapter (share links,
 * legacy /api/sync). Looks up the stored meta with the given client and
 * returns true (blocked) when the write would complete a flagged task, would
 * touch its meta (`touchesMeta`, which could clear the flag), or when the
 * lookup itself errors or finds no row while a guarded change is requested.
 */
export async function isTaskWriteBlocked(
  client: any,
  taskId: string,
  change: { completing: boolean; touchesMeta?: boolean },
): Promise<boolean> {
  if (!change.completing && !change.touchesMeta) return false;
  try {
    const { data, error } = await client
      .from("tasks")
      .select("devnotes_meta")
      .eq("id", taskId)
      .maybeSingle();
    if (error || !data) return true;
    return isUnauthenticatedMeta(data.devnotes_meta);
  } catch {
    return true;
  }
}

/**
 * Assignee for a task created through POST /api/mobile/tasks. Unauthenticated
 * reports are never assigned (no default, and a caller-supplied assignee is
 * ignored) so no real person is auto-assigned or notified. Everything else
 * keeps the existing rule: an explicit value (including null) wins, otherwise
 * the default agent user.
 */
export function resolveCreateAssignee(input: {
  requested: string | null | undefined;
  unauthenticated: boolean;
  defaultAssignee: string;
}): string | null {
  if (input.unauthenticated) return null;
  return input.requested !== undefined ? input.requested : input.defaultAssignee;
}
