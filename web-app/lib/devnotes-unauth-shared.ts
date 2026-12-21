/**
 * Client-safe helpers for the DevNotes "User Reported — Unauthenticated" flag.
 * No server imports: used by the badge component and by the server guard.
 *
 * Canonical representation: the base64 JSON inside a task's
 * `[DEVNOTES_META:<base64>]` token (tasks.devnotes_meta) carries
 *   unauthenticated: true            -> flagged (blocks completion, badge shown)
 *   unauthenticated_cleared_at/_by   -> audit trail once a human clears it
 * Workstream G's email reads `unauthenticated === true` from the same field.
 */

export const UNAUTHENTICATED_LABEL = "User Reported — Unauthenticated";

const TOKEN = /\[DEVNOTES_META:([^\]]+)\]/;

function decodeBase64Utf8(b64: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(b64, "base64").toString("utf8");
  }
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function parseDevnotesMetaObject(
  value?: string | null,
): Record<string, unknown> | null {
  if (!value) return null;
  const match = TOKEN.exec(value);
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(decodeBase64Utf8(match[1]));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** True when the meta token marks the task as an unauthenticated report. */
export function isUnauthenticatedMeta(value?: string | null): boolean {
  return parseDevnotesMetaObject(value)?.unauthenticated === true;
}

/** Works on camelCase (UI) and snake_case (DB/API) task shapes. */
export function isUnauthenticatedTask(task: unknown): boolean {
  if (!task || typeof task !== "object") return false;
  const t = task as Record<string, unknown>;
  const meta = t.devnotesMeta ?? t.devnotes_meta;
  return typeof meta === "string" && isUnauthenticatedMeta(meta);
}
