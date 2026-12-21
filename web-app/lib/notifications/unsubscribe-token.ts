import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "crypto";
import type { ScopeType } from "./scopes";

/**
 * Opaque, stateless unsubscribe tokens.
 *
 * The payload (email, scope type, scope id, expiry) is sealed with AES-256-GCM,
 * so the URL shows neither an email nor an id in any readable form, and any
 * tampering fails authentication. No database table is needed. The key is
 * derived (HKDF) from the app's existing server-only secret, the same one
 * lib/client-report/csrf.ts uses: AGENT_APPROVAL_SECRET, else
 * SUPABASE_SERVICE_ROLE_KEY. With neither set nothing can be sealed or opened
 * (fail closed). Token format: base64url(version(1) | iv(12) | tag(16) | ct).
 */
const VERSION = 1;
const TTL_MS = 2 * 365 * 24 * 60 * 60 * 1000;

export interface UnsubscribePayload {
  email: string;
  scopeType: ScopeType;
  scopeId: string;
  /** Profile id when known (traceability only; never required). */
  profileId?: string | null;
}

function secret(): string | null {
  return (
    process.env.AGENT_APPROVAL_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    null
  );
}

function deriveKey(info: string, s: string): Buffer {
  return Buffer.from(
    hkdfSync("sha256", Buffer.from(s, "utf8"), Buffer.alloc(0), info, 32),
  );
}

export function sealUnsubscribeToken(
  payload: UnsubscribePayload,
  now: Date = new Date(),
): string | null {
  const s = secret();
  if (!s) return null;
  const body = JSON.stringify({
    e: payload.email.trim().toLowerCase(),
    t: payload.scopeType,
    i: payload.scopeId,
    p: payload.profileId ?? null,
    x: now.getTime() + TTL_MS,
  });
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey("unsub-token-v1", s), iv);
  const ct = Buffer.concat([cipher.update(body, "utf8"), cipher.final()]);
  return Buffer.concat([
    Buffer.from([VERSION]),
    iv,
    cipher.getAuthTag(),
    ct,
  ]).toString("base64url");
}

const SCOPE_TYPES = new Set(["type", "task_parent", "section", "project", "org"]);

/** Returns the payload, or null for anything malformed, tampered, or expired. */
export function openUnsubscribeToken(
  token: unknown,
  now: Date = new Date(),
): UnsubscribePayload | null {
  const s = secret();
  if (!s || typeof token !== "string" || !/^[A-Za-z0-9_-]{40,1024}$/.test(token)) {
    return null;
  }
  try {
    const raw = Buffer.from(token, "base64url");
    if (raw.length < 1 + 12 + 16 + 1 || raw[0] !== VERSION) return null;
    const iv = raw.subarray(1, 13);
    const tag = raw.subarray(13, 29);
    const ct = raw.subarray(29);
    const decipher = createDecipheriv("aes-256-gcm", deriveKey("unsub-token-v1", s), iv);
    decipher.setAuthTag(tag);
    const json = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
    const p = JSON.parse(json) as Record<string, unknown>;
    if (
      typeof p.e !== "string" ||
      typeof p.t !== "string" ||
      !SCOPE_TYPES.has(p.t) ||
      typeof p.i !== "string" ||
      !p.i ||
      typeof p.x !== "number" ||
      p.x < now.getTime()
    ) {
      return null;
    }
    return {
      email: p.e,
      scopeType: p.t as ScopeType,
      scopeId: p.i,
      profileId: typeof p.p === "string" ? p.p : null,
    };
  } catch {
    return null;
  }
}

/** CSRF value for the confirm form, bound to the exact token. */
export function mintConfirmCsrf(token: string): string | null {
  const s = secret();
  if (!s) return null;
  return createHmac("sha256", deriveKey("unsub-csrf-v1", s))
    .update(token, "utf8")
    .digest("hex");
}

export function verifyConfirmCsrf(token: string, presented: unknown): boolean {
  const expected = mintConfirmCsrf(token);
  if (!expected || typeof presented !== "string" || presented.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(expected), Buffer.from(presented));
}
