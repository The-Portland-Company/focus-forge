import { REPORT_CSS_HASH } from "./render";
import { SSS_ORIGIN } from "./proof";

/** Headers for every response under /report/<token>, including the 404. */
export const REPORT_HEADERS: Record<string, string> = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  // "same-origin", not "no-referrer": "no-referrer" makes the browser send
  // Origin: null on the approval form's same-origin POST, which sameOrigin()
  // (csrf.ts) rejects, so every on-page approval toggle silently fails. With
  // "same-origin" the token is still never sent cross-origin (the proof CDN
  // can't see it), but the same-origin POST carries a real Origin. The HTML
  // <meta name="referrer"> in render.ts must match, or it overrides this.
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": [
    "default-src 'none'",
    `style-src '${REPORT_CSS_HASH}'`,
    // Proof images come only from Snap Shoot Share; data: serves the small inline TPC logo (images only, cannot execute). Agent Swarm images are links, so its host is not listed.
    `img-src ${SSS_ORIGIN} data:`,
    // Proof videos play in Snap Shoot Share's own embed; no other origin may be framed.
    `frame-src ${SSS_ORIGIN}`,
    "script-src 'none'",
    "base-uri 'none'",
    // The approval buttons post back to this same origin; nowhere else may receive a form.
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
};
