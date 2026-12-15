/**
 * The single 404 for everything under /report/. Edge-safe (no Node imports) so
 * middleware and the route return byte-identical responses, with the same
 * security headers, for invalid/expired/revoked tokens and unknown sub-paths.
 */
export const NOT_FOUND_HTML =
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex, nofollow"><title>Not found</title></head><body><p>Not found.</p></body></html>';

export const NOT_FOUND_HEADERS: Record<string, string> = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'none'; img-src 'none'; script-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

/** Exactly /report/<one segment>, optional trailing slash. */
export const REPORT_PATH_RE = /^\/report\/[^/]+\/?$/;

/** Exactly /report/<43-char token>/unlock: the only mutation path under /report (POST only). */
export const REPORT_UNLOCK_PATH_RE = /^\/report\/[A-Za-z0-9_-]{43}\/unlock$/;

export function notFoundResponse(init?: { status?: number; headers?: Record<string, string> }): Response {
  return new Response(NOT_FOUND_HTML, {
    status: init?.status ?? 404,
    headers: { ...NOT_FOUND_HEADERS, ...(init?.headers ?? {}) },
  });
}
