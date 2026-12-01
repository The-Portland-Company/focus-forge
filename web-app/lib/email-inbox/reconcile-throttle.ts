/**
 * Decide whether a completed mailbox sync should start
 * `runMailboxReconcileInBackground` (Sent/Drafts, read-state, folder mirror,
 * spam sweep).
 *
 * Empty (no-op) inbound syncs must not kick off that work every poll — that
 * was a primary Disk IO driver. They may still run a periodic catch-up so
 * Gmail-side read/Sent/folder changes do not go stale all day.
 *
 * Syncs that ingested new mail are also capped at once per throttle window
 * so a burst of messages cannot start overlapping reconciles.
 */

export const MAILBOX_RECONCILE_THROTTLE_MS = 10 * 60 * 1000;

export function shouldRunMailboxReconcile(params: {
  isNoOp: boolean;
  lastReconcileAt: number | undefined;
  now?: number;
  throttleMs?: number;
}): boolean {
  const now = params.now ?? Date.now();
  const last = params.lastReconcileAt ?? 0;
  const throttleMs = params.throttleMs ?? MAILBOX_RECONCILE_THROTTLE_MS;
  const throttleElapsed = last === 0 || now - last >= throttleMs;

  if (!throttleElapsed) {
    return false;
  }

  // No-op: only the periodic 10-minute catch-up (including the first sync
  // after process start, when lastReconcileAt is unset).
  // Non-no-op: also only when the window has elapsed.
  return true;
}
