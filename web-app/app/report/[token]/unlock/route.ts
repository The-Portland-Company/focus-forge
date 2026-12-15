import { getAdminClient } from "@/lib/supabase/admin";
import { clientIpFromHeaders } from "@/lib/client-report/client-ip";
import { checkTokenRateLimit, rateLimitKey } from "@/lib/api/rate-limit";
import { handleUnlockPost } from "@/lib/client-report/handlers";

/**
 * POST /report/<token>/unlock: verify a passcode, nothing else. The only
 * mutation reachable under /report. See handleUnlockPost for the CSRF,
 * lockout and identical-response rules.
 */
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  props: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await props.params;
  const admin = getAdminClient();
  return handleUnlockPost(request, token, {
    admin,
    allow: (key, max, windowMs) => checkTokenRateLimit(rateLimitKey("client-report", key), { max, windowMs }).allowed,
    clientIp: clientIpFromHeaders(request.headers),
  });
}
