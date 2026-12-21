import { notFoundResponse } from "@/lib/client-report/not-found";
import { sameOrigin } from "@/lib/client-report/csrf";
import {
  mintConfirmCsrf,
  openUnsubscribeToken,
  verifyConfirmCsrf,
} from "./unsubscribe-token";
import { SCOPE_DESCRIPTIONS } from "./scopes";
import { defaultPreferenceStore, type PreferenceStore } from "./preferences";

/**
 * Two-step unsubscribe, modelled on /report/<token>.
 *   GET  /unsubscribe/<token> : shows what will be suppressed + a confirm button
 *                               (changes nothing).
 *   POST /unsubscribe/<token> : suppresses. Browser form: needs the CSRF value
 *                               (bound to the token) and a same-origin request.
 *                               Mail-client one-click (RFC 8058, body exactly
 *                               "List-Unsubscribe=One-Click", sent for the
 *                               List-Unsubscribe-Post header) is also honoured;
 *                               the token itself is the credential there.
 */
const MAX_BODY = 2048;

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (c) => ESC[c]);

const HEADERS: Record<string, string> = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

function page(title: string, bodyHtml: string, status = 200) {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex, nofollow"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{margin:0;padding:48px 20px;background:#0a0a0a;color:#d4d4d8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}main{max-width:480px;margin:0 auto;background:#27272a;border:1px solid #3f3f46;border-radius:14px;padding:28px}h1{font-size:20px;color:#fff;margin:0 0 12px}p{font-size:15px;line-height:24px}button{background:#fff;color:#0a0a0a;border:0;border-radius:8px;padding:10px 18px;font-size:14px;font-weight:600;cursor:pointer}</style></head><body><main>${bodyHtml}</main></body></html>`;
  return new Response(html, { status, headers: HEADERS });
}

export function handleUnsubscribeGet(token: string): Response {
  const p = openUnsubscribeToken(token);
  const csrf = p ? mintConfirmCsrf(token) : null;
  if (!p || !csrf) return notFoundResponse();
  return page(
    "Confirm unsubscribe",
    `<h1>Stop these emails?</h1>
<p>You will no longer get Focus: Forge notification emails for ${escapeHtml(SCOPE_DESCRIPTIONS[p.scopeType])}.</p>
<form method="post" action="">
<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
<button type="submit">Confirm unsubscribe</button>
</form>`,
  );
}

export async function handleUnsubscribePost(
  request: Request,
  token: string,
  store: PreferenceStore = defaultPreferenceStore(),
): Promise<Response> {
  const p = openUnsubscribeToken(token);
  if (!p) return notFoundResponse();

  const ctype = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (ctype !== "application/x-www-form-urlencoded") return notFoundResponse();
  const raw = await request.text();
  if (raw.length > MAX_BODY) return notFoundResponse();
  const form = new URLSearchParams(raw);

  const oneClick = form.get("List-Unsubscribe") === "One-Click";
  if (!oneClick) {
    if (!sameOrigin(request) || !verifyConfirmCsrf(token, form.get("csrf"))) {
      return notFoundResponse();
    }
  }

  try {
    await store.suppress({
      email: p.email,
      scopeType: p.scopeType,
      scopeId: p.scopeId,
      profileId: p.profileId,
    });
  } catch (error) {
    console.error("Unsubscribe failed", { scopeType: p.scopeType, error });
    return page("Something went wrong", "<h1>Something went wrong</h1><p>Please try again in a moment.</p>", 500);
  }
  return page(
    "Unsubscribed",
    `<h1>You are unsubscribed</h1><p>You will no longer get Focus: Forge notification emails for ${escapeHtml(SCOPE_DESCRIPTIONS[p.scopeType])}.</p>`,
  );
}
