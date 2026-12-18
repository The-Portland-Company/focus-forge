import { REPORT_CSS_HASH } from "./render";
import { SSS_ORIGIN } from "./proof";

/** Headers for every response under /report/<token>, including the 404. */
export const REPORT_HEADERS: Record<string, string> = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": [
    "default-src 'none'",
    `style-src '${REPORT_CSS_HASH}'`,
    // Proof images come only from Snap Shoot Share. Agent Swarm images are links, so its host is not listed.
    `img-src ${SSS_ORIGIN}`,
    // Proof videos play in Snap Shoot Share's own embed; no other origin may be framed.
    `frame-src ${SSS_ORIGIN}`,
    "script-src 'none'",
    "base-uri 'none'",
    // The approval buttons post back to this same origin; nowhere else may receive a form.
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
};
