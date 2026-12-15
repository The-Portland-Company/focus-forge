import { cookies } from "next/headers";
import { getTpcSession, ACCESS_COOKIE } from "@/lib/auth/tpc-session";
import { resolveForgeProfile } from "@/lib/auth/local-identity";
import { resolveIssuer } from "@/src/vendor/tpc-auth/types";
import type { ReportViewer } from "./access";

/**
 * The report viewer from the app's own TPC session. The email only counts when
 * the identity provider marks it verified (token claim, else userinfo). Absent
 * proof of verification means no email, never "assume verified".
 */
export async function resolveReportViewer(): Promise<ReportViewer | null> {
  const ctx = await getTpcSession();
  if (!ctx) return null;

  let verifiedEmail: string | null = null;
  const claim = ctx.claims?.email_verified;
  if (ctx.email && claim === true) verifiedEmail = ctx.email.toLowerCase();
  else if (ctx.email && claim === undefined) verifiedEmail = await userinfoVerifiedEmail();

  let userId: string | null = null;
  try {
    userId = (await resolveForgeProfile({ sub: ctx.sub, email: claim === false ? undefined : ctx.email, claims: ctx.claims }))?.id ?? null;
  } catch {
    userId = null;
  }
  return { userId, verifiedEmail };
}

async function userinfoVerifiedEmail(): Promise<string | null> {
  try {
    const token = (await cookies()).get(ACCESS_COOKIE)?.value;
    if (!token) return null;
    const res = await fetch(`${resolveIssuer()}/oauth/userinfo`, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const body = (await res.json()) as { email?: unknown; email_verified?: unknown };
    return body.email_verified === true && typeof body.email === "string" ? body.email.toLowerCase() : null;
  } catch {
    return null;
  }
}
