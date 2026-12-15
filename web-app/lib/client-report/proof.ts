/**
 * Proof videos for the Client Report. Videos are never stored or streamed by
 * Focus Forge. A task lists them with labelled lines,
 *
 *   Proof video: https://snap-shoot-share-api.the-portland-company.workers.dev/watch/u/<clientId>/ab12cd34.mp4 | Budget saves after refresh
 *   Proof video: https://snap-shoot-share-api.the-portland-company.workers.dev/e/u/<clientId>/ef56gh78.mp4
 *
 * (repeatable; the caption after " | " is optional). DEFAULT-DENY: only exact
 * Snap Shoot Share production watch/embed URLs are accepted; anything else is
 * dropped. The embed and "open" URLs are rebuilt from constants plus the
 * validated key, never echoed from the input.
 */

/** The only host a proof video may come from (Snap Shoot Share production worker). */
export const SSS_HOST = "snap-shoot-share-api.the-portland-company.workers.dev";
export const SSS_ORIGIN = `https://${SSS_HOST}`;

export const MAX_PROOF_VIDEOS = 8;
const MAX_CAPTION = 120;
// <key> as the worker mints it for a tenant: u/<clientId>/<id>.mp4 (or .webm).
const KEY_RE = /^u\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{4,64}\.(?:mp4|webm)$/;

export interface ProofVideo {
  key: string;
  /** Official chrome-free player (iframe target). */
  embedUrl: string;
  /** Full watch page ("Open in Snap Shoot Share"). */
  watchUrl: string;
  caption: string | null;
}

/** Validates one URL string; returns the key or null. */
export function proofVideoKey(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 300 || /[\s\u0000-\u001f\u007f\\]/.test(raw)) return null;
  if (!/^https:\/\//i.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  if (u.hostname !== SSS_HOST) return null; // exact: no suffix match, no trailing dot, no lookalike
  if (/%|\/\/|\.\./.test(u.pathname)) return null; // no encoded slashes, empty segments or traversal
  const m = /^\/(?:watch|e)\/(.+)$/.exec(u.pathname);
  if (!m || !KEY_RE.test(m[1])) return null;
  return m[1];
}

export function parseProofVideos(description: string | null | undefined): ProofVideo[] {
  if (!description || typeof description !== "string") return [];
  const out: ProofVideo[] = [];
  const seen = new Set<string>();
  for (const raw of description.slice(0, 40000).replace(/\r\n?/g, "\n").split("\n")) {
    const m = /^[\s>*\-•]*(?:\*\*)?proof video(?:\*\*)?\s*:\s*(\S+)(?:\s*\|\s*(.*))?$/i.exec(raw.replace(/\*\*/g, ""));
    if (!m) continue;
    const key = proofVideoKey(m[1]);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const caption = (m[2] ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_CAPTION);
    out.push({ key, embedUrl: `${SSS_ORIGIN}/e/${key}`, watchUrl: `${SSS_ORIGIN}/watch/${key}`, caption: caption || null });
    if (out.length >= MAX_PROOF_VIDEOS) break;
  }
  return out;
}
