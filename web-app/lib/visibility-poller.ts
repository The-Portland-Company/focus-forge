/**
 * Visibility-aware background poller.
 *
 * Every background poll costs database reads (and sometimes writes). A hidden
 * tab has nobody looking at it, so it should poll rarely or not at all, and it
 * should catch up the moment the user comes back. This helper owns that rule so
 * each caller does not re-implement it:
 *
 * - visible: run `run` every `visibleMs`.
 * - hidden: run every `hiddenMs`, or never when `hiddenMs` is null.
 * - on becoming visible: run immediately when at least `catchUpAfterMs` has
 *   passed since the last run (default: `visibleMs`), so a quick tab switch does
 *   not fire a request but a long absence refreshes at once.
 * - runs never overlap: a tick that fires while the previous run is still in
 *   flight is skipped.
 */

export type VisibilityPollerEnv = {
  isHidden: () => boolean;
  onVisibilityChange: (listener: () => void) => () => void;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

export type VisibilityPollerOptions = {
  run: () => unknown;
  visibleMs: number;
  /** Interval while hidden; null pauses polling entirely while hidden. */
  hiddenMs: number | null;
  /** Minimum time since the last run before a visible-again catch-up run. */
  catchUpAfterMs?: number;
  env?: VisibilityPollerEnv;
};

const browserEnv = (): VisibilityPollerEnv => ({
  isHidden: () =>
    typeof document !== "undefined" && document.visibilityState === "hidden",
  onVisibilityChange: (listener) => {
    if (typeof document === "undefined") return () => undefined;
    document.addEventListener("visibilitychange", listener);
    return () => document.removeEventListener("visibilitychange", listener);
  },
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});

/** Starts the poller (first run is after one interval, not immediate). */
export function startVisibilityPoller(
  options: VisibilityPollerOptions,
): () => void {
  const env = options.env ?? browserEnv();
  const catchUpAfterMs = options.catchUpAfterMs ?? options.visibleMs;
  let stopped = false;
  let timer: unknown = null;
  let running = false;
  let lastRunAt = env.now();

  const clear = () => {
    if (timer !== null) {
      env.clearTimer(timer);
      timer = null;
    }
  };

  const execute = async () => {
    if (running || stopped) return;
    running = true;
    lastRunAt = env.now();
    try {
      await options.run();
    } catch {
      // Background polling is best-effort; callers handle their own errors.
    } finally {
      running = false;
    }
  };

  const schedule = () => {
    clear();
    if (stopped) return;
    const delay = env.isHidden() ? options.hiddenMs : options.visibleMs;
    if (delay === null) return;
    timer = env.setTimer(() => {
      timer = null;
      void execute().finally(schedule);
    }, delay);
  };

  const stopListening = env.onVisibilityChange(() => {
    if (stopped) return;
    if (!env.isHidden() && env.now() - lastRunAt >= catchUpAfterMs) {
      void execute();
    }
    schedule();
  });

  schedule();

  return () => {
    stopped = true;
    clear();
    stopListening();
  };
}
