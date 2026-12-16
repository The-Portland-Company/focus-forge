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
/** Videos, images and runs together. */
export const MAX_PROOF_ITEMS = 8;
export const MAX_STEPS = 30;
export const MAX_STEP_CHARS = 160;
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
  /** Declared (or implied by host) data source; null = not from Agent Swarm. */
  source: ProofSource;
  /** What appears on screen, in order (indented lines under the Proof video line). */
  steps: string[];
}

/** Where a piece of evidence came from. Only Agent Swarm is badged. */
export type ProofSource = "agent-swarm" | null;

/** Agent Swarm production hosts (wrangler.control.toml routes of the Swarm Tester app). Exact match only. */
export const AGENT_SWARM_HOSTS: readonly string[] = ["app.agentswarmapp.com", "swarm-tester.theportlandcompany.com"];

/** A proof image or Agent Swarm run link. `src` is set only when the image may be rendered (allow-listed image host). */
export interface ProofExtra {
  kind: "image" | "run";
  /** Rebuilt from constants plus validated parts, never echoed. */
  href: string;
  src: string | null;
  caption: string | null;
  source: ProofSource;
  /** Steps listed under a Proof image line; always empty for runs. */
  steps: string[];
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

/** Splits "caption | source: agent-swarm" into caption and source. Only the exact token counts; any other source segment is dropped. */
export function splitCaptionSource(rest: string | undefined): { caption: string | null; source: ProofSource } {
  const parts = (rest ?? "").split("|").map((x) => x.trim());
  let source: ProofSource = null;
  const last = parts[parts.length - 1] ?? "";
  if (/^source\s*:/i.test(last)) {
    if (/^source\s*:\s*agent-swarm$/.test(last)) source = "agent-swarm";
    parts.pop();
  }
  const caption = parts.join(" | ").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_CAPTION);
  return { caption: caption || null, source };
}

function parseHttpsUrl(raw: unknown): URL | null {
  if (typeof raw !== "string" || raw.length > 300 || /[\s\u0000-\u001f\u007f\\]/.test(raw)) return null;
  if (!/^https:\/\//i.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  if (/%|\/\/|\.\./.test(u.pathname)) return null;
  return u;
}

const IMG_KEY_RE = /^u\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{4,64}\.(?:png|jpe?g|webp|gif)$/;
const AS_RUN_PATH_RE = /^\/(?:runs|s)\/[A-Za-z0-9_-]{1,100}$/;
// An Agent Swarm "image" link must look like an image file, a run/share page, or an artifact/screenshot path.
const AS_IMG_FILE_RE = /^(?:\/[A-Za-z0-9_-]{1,64}){1,6}\.(?:png|jpe?g|webp|gif)$/;
const AS_ARTIFACT_PATH_RE = /^\/api\/(?:artifacts?|screenshots?)\/[A-Za-z0-9_-]{1,100}$/;
const AS_IMG_PATH_RE = { test: (p: string) => AS_IMG_FILE_RE.test(p) || AS_ARTIFACT_PATH_RE.test(p) || AS_RUN_PATH_RE.test(p) };

/** True for an exact Agent Swarm production host (no suffix, port, userinfo or trailing dot). */
export function isAgentSwarmHost(host: string): boolean {
  return AGENT_SWARM_HOSTS.includes(host);
}

/** A "Proof image:" URL. Renders only from Snap Shoot Share; an Agent Swarm image is a link. Anything else is dropped. */
export function proofImage(raw: unknown, caption: string | null, declared: ProofSource, steps: string[] = []): ProofExtra | null {
  const u = parseHttpsUrl(raw);
  if (!u) return null;
  if (u.hostname === SSS_HOST) {
    const m = /^\/s\/(.+)$/.exec(u.pathname);
    if (!m || !IMG_KEY_RE.test(m[1])) return null;
    const url = `${SSS_ORIGIN}/s/${m[1]}`;
    return { kind: "image", href: url, src: url, caption, source: declared, steps };
  }
  if (isAgentSwarmHost(u.hostname)) {
    if (!AS_IMG_PATH_RE.test(u.pathname)) return null;
    return { kind: "image", href: `https://${u.hostname}${u.pathname}`, src: null, caption, source: "agent-swarm", steps };
  }
  return null;
}

/** A "Proof run:" URL: an Agent Swarm run or share page, exact host and path shape only. */
export function proofRun(raw: unknown, caption: string | null): ProofExtra | null {
  const u = parseHttpsUrl(raw);
  if (!u || !isAgentSwarmHost(u.hostname) || !AS_RUN_PATH_RE.test(u.pathname)) return null;
  return { kind: "run", href: `https://${u.hostname}${u.pathname}`, src: null, caption, source: "agent-swarm", steps: [] };
}

const PROOF_LINE_RE = /^[\s>*\-•]*(?:\*\*)?proof (?:video|image|run)(?:\*\*)?\s*:/i;

/**
 * Steps for the proof line at lines[i]: the indented continuation lines (tab or
 * 2+ spaces) directly under it, one step per line, until a blank line, a
 * flush-left line or another proof line. Leading "N.", "N)" or "-" markers are
 * dropped. Plain text only: control characters out, 160 chars each, 30 steps.
 */
export function stepsAfter(lines: string[], i: number): string[] {
  const out: string[] = [];
  for (let j = i + 1; j < lines.length && out.length < MAX_STEPS; j++) {
    const raw = lines[j];
    if (!/^(\t| {2,})\S/.test(raw) || PROOF_LINE_RE.test(raw)) break;
    const step = raw
      .replace(/\*\*/g, "")
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .trim()
      .replace(/^(?:\d{1,3}\s*[.)]|[-•*])(?:\s+|$)/, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_STEP_CHARS);
    if (step) out.push(step);
  }
  return out;
}

export function parseProofVideos(description: string | null | undefined): ProofVideo[] {
  if (!description || typeof description !== "string") return [];
  const out: ProofVideo[] = [];
  const seen = new Set<string>();
  const lines = description.slice(0, 40000).replace(/\r\n?/g, "\n").split("\n");
  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
    const m = /^[\s>*\-•]*(?:\*\*)?proof video(?:\*\*)?\s*:\s*(\S+)(?:\s*\|\s*(.*))?$/i.exec(raw.replace(/\*\*/g, ""));
    if (!m) continue;
    const key = proofVideoKey(m[1]);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const { caption, source } = splitCaptionSource(m[2]);
    out.push({ key, embedUrl: `${SSS_ORIGIN}/e/${key}`, watchUrl: `${SSS_ORIGIN}/watch/${key}`, caption, source, steps: stepsAfter(lines, li) });
    if (out.length >= MAX_PROOF_VIDEOS) break;
  }
  return out;
}

/** "Proof image:" and "Proof run:" lines, in order, deduplicated by href. */
export function parseProofExtras(description: string | null | undefined): ProofExtra[] {
  if (!description || typeof description !== "string") return [];
  const out: ProofExtra[] = [];
  const seen = new Set<string>();
  const lines = description.slice(0, 40000).replace(/\r\n?/g, "\n").split("\n");
  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
    const m = /^[\s>*\-•]*(?:\*\*)?proof (image|run)(?:\*\*)?\s*:\s*(\S+)(?:\s*\|\s*(.*))?$/i.exec(raw.replace(/\*\*/g, ""));
    if (!m) continue;
    const { caption, source } = splitCaptionSource(m[3]);
    const item = m[1].toLowerCase() === "image" ? proofImage(m[2], caption, source, stepsAfter(lines, li)) : proofRun(m[2], caption);
    if (!item || seen.has(item.href)) continue;
    seen.add(item.href);
    out.push(item);
    if (out.length >= MAX_PROOF_ITEMS) break;
  }
  return out;
}
