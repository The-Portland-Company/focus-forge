/**
 * Best-effort real client IP for rate limiting. Never trusts the FIRST
 * x-forwarded-for entry (the client controls it). Order:
 *  1. cf-connecting-ip: set by Cloudflare, which fronts production (a client
 *     value is overwritten there).
 *  2. the LAST x-forwarded-for entry: appended by the nearest proxy.
 * Returns null when neither exists; callers must then skip per-IP limiting
 * rather than put every viewer in one shared bucket.
 */
export function clientIpFromHeaders(headers: { get(name: string): string | null }): string | null {
  const cf = headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf.slice(0, 64);
  const parts = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const last = parts[parts.length - 1];
  return last ? last.slice(0, 64) : null;
}
