// Bridge between a TPC Auth viewer and this app's still-local `profiles`
// table, for the window between "web login moved to TPC" and "the identity
// backfill + tpc_sub read-path switch is done" (see
// supabase/migrations/20260924000000_tpc_auth_additive.sql /
// 20260924000001_tpc_auth_deferred_drop.sql).
//
// Three things happen here:
//
// 1. `resolveForgeProfile(ctx, accessToken?)` is the single identity-mapping
//    rule for the whole app: resolve by `profiles.tpc_sub` first (fast path),
//    then by exact lowercase match against ALL of the caller's *verified*
//    emails (token claim + TPC Auth userinfo `emails`), (re)linking
//    `tpc_sub` on a unique hit, refusing on ambiguity, and returning
//    null when nothing matches. An unverified/absent email never links or
//    creates. See `resolveForgeProfileWith` for the full rules. This mirrors
//    lib/mobile/api.ts's `verifyMobileAccessTokenOrPat`, the other caller;
//    don't let a third copy of this logic grow back.
//
// 2. `resolveLocalUser(viewer)` is the web-session wrapper around it, for
//    routes/pages using `getViewer()`.
//
// 3. `scopedSupabaseClient(localUserId)` mints a short-lived Supabase-
//    compatible JWT (HS256, signed with SUPABASE_JWT_SECRET, `sub =
//    localUserId`) and hands it to a plain supabase-js client via the
//    Authorization header. PostgREST reads `sub` out of that JWT into
//    `auth.uid()`, so existing Row Level Security policies (`user_id =
//    auth.uid()`, and organization policies that join through
//    `user_organizations`) keep enforcing exactly as they did when the
//    browser held a real Supabase session — without this app minting or
//    storing Supabase sessions any more. This is the piece that makes the
//    mechanical `getViewer()` swap in the API routes safe: routes keep using
//    the same RLS-scoped `supabase` client shape, just sourced from a TPC
//    viewer instead of a Supabase cookie session.
import jwt from "jsonwebtoken";
import { createClient as createSupabaseJsClient } from "@supabase/supabase-js";
import { getAdminClient } from "@/lib/supabase/admin";
import type { Database } from "@/lib/supabase/database.types";
import { resolveIssuer } from "@/src/vendor/tpc-auth/types";
import type { Viewer } from "./tpc-session";

export interface LocalUser {
  id: string;
  email: string;
}

export interface TpcIdentity {
  sub: string;
  email?: string;
  claims?: Record<string, unknown>;
}

const localUserCache = new Map<string, { expires: number; user: LocalUser | null }>();
const CACHE_TTL_MS = 30_000;

/** The caller's verified emails, lowercased/deduped, `primary` first. */
export interface VerifiedEmails {
  primary: string | null;
  all: string[];
}

// Conservative shape check. Values go into a PostgREST `in.(...)` list, so
// reject anything that could break out of it (quotes, commas, parens,
// backslashes, whitespace). `_` and `%` are fine: `in` is exact equality, so
// they are literals, never wildcards.
const SAFE_EMAIL = /^[^\s"',()\\]+@[^\s"',()\\]+$/;

export function normalizeEmails(list: unknown[]): string[] {
  const out: string[] = [];
  for (const raw of list) {
    if (typeof raw !== "string") continue;
    const e = raw.trim().toLowerCase();
    if (e && SAFE_EMAIL.test(e) && !out.includes(e)) out.push(e);
  }
  return out;
}

/**
 * Best-effort fetch of the caller's VERIFIED emails from TPC Auth userinfo.
 * Reads the `emails` array (verified, includes primary); falls back to the
 * single `email` when `emails` is absent (older TPC Auth deploys).
 */
async function fetchTpcUserinfoEmails(accessToken: string): Promise<string[]> {
  try {
    const issuer = resolveIssuer();
    const res = await fetch(`${issuer}/oauth/userinfo`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return [];
    const body = (await res.json()) as {
      email?: unknown;
      email_verified?: unknown;
      emails?: unknown;
    };
    if (Array.isArray(body?.emails)) {
      // Server contract: every entry is already verified.
      const list = body.emails as unknown[];
      return normalizeEmails(
        typeof body.email === "string" && body.email_verified !== false
          ? [body.email, ...list]
          : list,
      );
    }
    if (body?.email_verified === false) return [];
    return typeof body?.email === "string" ? normalizeEmails([body.email]) : [];
  } catch {
    return [];
  }
}

type AdminClient = ReturnType<typeof getAdminClient>;

export interface ResolveDeps {
  svc: AdminClient;
  fetchEmails: (accessToken: string) => Promise<string[]>;
}

/**
 * TPC subs are NOT Forge ids — Forge's `created_by`/`assigned_to`/`profiles.id`
 * etc. are local ids. Resolve the caller's Forge profile ONCE and stay linked:
 *
 * 1. Fast path: `profiles.tpc_sub = sub`.
 * 2. Else match `profiles.email` (exact, lowercase equality) against ALL of the
 *    caller's VERIFIED emails (userinfo `emails`, else the single token /
 *    userinfo `email`).
 *    - exactly one profile: (re)link it — set `tpc_sub = sub`, even if it was
 *      NULL or held a different stale value — and return it.
 *    - several distinct profiles: ambiguous; refuse (null) and log.
 *    - none: return null (never creates a profile; profiles.id FKs auth.users).
 *
 * SECURITY: the re-link (including overwriting a stale tpc_sub) is safe ONLY
 * because the match is on an email the identity provider VERIFIED for this
 * caller; that proves ownership of the profile's email. An unverified or
 * absent email NEVER links anything (returns null). Never add a
 * code path here that links on an unverified claim.
 */
export async function resolveForgeProfileWith(
  ctx: TpcIdentity,
  accessToken: string | undefined,
  deps: ResolveDeps,
): Promise<LocalUser | null> {
  const { svc } = deps;

  const bySub = await findBySub(svc, ctx.sub);
  if (bySub) return bySub;

  // A token-claim email counts ONLY when the claim says `email_verified ===
  // true`. Absent or false means unverified (same rule as
  // lib/client-report/viewer.ts). Verified emails otherwise come from
  // userinfo, whose `emails` are verified by contract.
  const claimEmail = ctx.claims?.email_verified === true ? ctx.email : undefined;
  const emails = normalizeEmails([
    ...(claimEmail ? [claimEmail] : []),
    ...(accessToken ? await deps.fetchEmails(accessToken) : []),
  ]);
  if (emails.length === 0) return null;

  const { data: matches, error } = await svc
    .from("profiles")
    .select("id, email, tpc_sub")
    .in("email", emails);
  if (error) {
    console.error("[forge-identity] profile lookup failed", error.message);
    return null;
  }

  const rows = (matches ?? []) as Array<{ id: string; email: string | null; tpc_sub: string | null }>;
  const distinct = [...new Map(rows.map((r) => [String(r.id), r])).values()];

  if (distinct.length > 1) {
    console.error(
      "[forge-identity] ambiguous: verified emails match multiple profiles; refusing to link",
      { sub: ctx.sub, profileIds: distinct.map((r) => String(r.id)) },
    );
    return null;
  }

  if (distinct.length === 1) {
    const row = distinct[0];
    if (row.tpc_sub !== ctx.sub) {
      const { error: upErr } = await svc
        .from("profiles")
        .update({ tpc_sub: ctx.sub })
        .eq("id", row.id);
      if (upErr) {
        // Unique index on tpc_sub: a concurrent request may have linked first.
        const raced = await findBySub(svc, ctx.sub);
        if (raced) return raced;
        console.error("[forge-identity] relink failed", upErr.message);
        return null;
      }
    }
    return { id: String(row.id), email: row.email ?? "" };
  }

  // No profile owns any verified email: return null. We never create a
  // profile here — profiles.id has an FK to auth.users, so provisioning
  // belongs to the signup flow, not identity resolution.
  return null;
}

async function findBySub(svc: AdminClient, sub: string): Promise<LocalUser | null> {
  const { data } = await svc
    .from("profiles")
    .select("id, email")
    .eq("tpc_sub", sub)
    .limit(1);
  const row = data?.[0];
  return row?.id ? { id: String(row.id), email: row.email ?? "" } : null;
}

/** See `resolveForgeProfileWith`. `accessToken` lets userinfo supply verified emails. */
export async function resolveForgeProfile(
  ctx: TpcIdentity,
  accessToken?: string,
): Promise<LocalUser | null> {
  return resolveForgeProfileWith(ctx, accessToken, {
    svc: getAdminClient(),
    fetchEmails: fetchTpcUserinfoEmails,
  });
}

/** Look up the local `profiles` row for a TPC viewer. See `resolveForgeProfile`. */
export async function resolveLocalUser(viewer: Viewer): Promise<LocalUser | null> {
  const cacheKey = viewer.sub;
  const cached = localUserCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.user;

  const user = await resolveLocalUserWith(viewer, {
    svc: getAdminClient(),
    fetchEmails: fetchTpcUserinfoEmails,
  });
  localUserCache.set(cacheKey, { expires: Date.now() + CACHE_TTL_MS, user });
  return user;
}

/** Uncached, dependency-injected core of `resolveLocalUser` (web-session path). */
export function resolveLocalUserWith(
  viewer: Viewer,
  deps: ResolveDeps,
): Promise<LocalUser | null> {
  return resolveForgeProfileWith(
    { sub: viewer.sub, email: viewer.email, claims: viewer.claims },
    undefined,
    deps,
  );
}

/** Seconds a `mintScopedJwt` token stays valid for. Keep in sync with the sign call below. */
export const SCOPED_JWT_TTL_S = 5 * 60;

/**
 * Mints the same short-lived HS256 JWT `scopedSupabaseClient` hands to
 * server-side supabase-js clients, for a caller that needs the raw token —
 * currently `/api/auth/realtime-token`, which hands it to the browser so
 * `supabase.realtime.setAuth(token)` can authenticate a `postgres_changes`
 * subscription as this user (Realtime enforces RLS using the socket's JWT,
 * same as PostgREST does for REST requests).
 */
export function mintScopedJwt(localUserId: string): string {
  const secret = process.env.SUPABASE_JWT_SECRET;
  if (!secret) {
    throw new Error(
      "SUPABASE_JWT_SECRET is not set — required to bridge a TPC viewer onto Supabase RLS. " +
        "Same value as the project's JWT secret (Supabase dashboard > Settings > API).",
    );
  }
  return jwt.sign(
    { sub: localUserId, role: "authenticated", aud: "authenticated" },
    secret,
    { expiresIn: SCOPED_JWT_TTL_S },
  );
}

/**
 * A Supabase client whose requests carry a JWT asserting `auth.uid() =
 * localUserId`, so existing RLS policies apply exactly as they did under a
 * real Supabase session. NOT a substitute for `createServiceClient()` — this
 * client is still RLS-scoped, just to a caller-supplied id rather than a
 * cookie session.
 */
export function scopedSupabaseClient(localUserId: string) {
  const token = mintScopedJwt(localUserId);
  return createSupabaseJsClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    },
  );
}
