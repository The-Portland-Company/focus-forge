import assert from "node:assert/strict";
import test from "node:test";

import {
  startVisibilityPoller,
  type VisibilityPollerEnv,
} from "../visibility-poller";

function makeEnv() {
  let now = 0;
  let hidden = false;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let listener: (() => void) | null = null;

  const env: VisibilityPollerEnv = {
    isHidden: () => hidden,
    onVisibilityChange: (l) => {
      listener = l;
      return () => {
        listener = null;
      };
    },
    now: () => now,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (h) => {
      timers.delete(h as number);
    },
  };

  return {
    env,
    pendingTimers: () => timers.size,
    hasListener: () => listener !== null,
    setHidden(value: boolean) {
      hidden = value;
      listener?.();
    },
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await new Promise((r) => setImmediate(r));
      }
      now = target;
    },
  };
}

test("runs every visibleMs while visible", async () => {
  const h = makeEnv();
  let runs = 0;
  const stop = startVisibilityPoller({
    run: () => void runs++,
    visibleMs: 100,
    hiddenMs: null,
    env: h.env,
  });
  await h.advance(350);
  assert.equal(runs, 3);
  stop();
});

test("pauses while hidden when hiddenMs is null", async () => {
  const h = makeEnv();
  let runs = 0;
  const stop = startVisibilityPoller({
    run: () => void runs++,
    visibleMs: 100,
    hiddenMs: null,
    env: h.env,
  });
  h.setHidden(true);
  assert.equal(h.pendingTimers(), 0);
  await h.advance(10_000);
  assert.equal(runs, 0);
  stop();
});

test("backs off to hiddenMs while hidden", async () => {
  const h = makeEnv();
  let runs = 0;
  const stop = startVisibilityPoller({
    run: () => void runs++,
    visibleMs: 100,
    hiddenMs: 1000,
    env: h.env,
  });
  h.setHidden(true);
  await h.advance(3500);
  assert.equal(runs, 3);
  stop();
});

test("catches up immediately when visible again after a long absence", async () => {
  const h = makeEnv();
  let runs = 0;
  const stop = startVisibilityPoller({
    run: () => void runs++,
    visibleMs: 100,
    hiddenMs: null,
    env: h.env,
  });
  h.setHidden(true);
  await h.advance(5000);
  assert.equal(runs, 0);
  h.setHidden(false);
  await new Promise((r) => setImmediate(r));
  assert.equal(runs, 1);
  stop();
});

test("does not catch up on a quick tab switch", async () => {
  const h = makeEnv();
  let runs = 0;
  const stop = startVisibilityPoller({
    run: () => void runs++,
    visibleMs: 1000,
    hiddenMs: null,
    env: h.env,
  });
  await h.advance(200);
  h.setHidden(true);
  h.setHidden(false);
  await new Promise((r) => setImmediate(r));
  assert.equal(runs, 0);
  stop();
});

test("never overlaps runs", async () => {
  const h = makeEnv();
  let active = 0;
  let maxActive = 0;
  let release: () => void = () => undefined;
  const stop = startVisibilityPoller({
    run: () =>
      new Promise<void>((resolve) => {
        active++;
        maxActive = Math.max(maxActive, active);
        release = () => {
          active--;
          resolve();
        };
      }),
    visibleMs: 100,
    hiddenMs: null,
    env: h.env,
  });
  await h.advance(100);
  assert.equal(active, 1);
  h.setHidden(true);
  h.setHidden(false);
  await new Promise((r) => setImmediate(r));
  assert.equal(maxActive, 1);
  release();
  stop();
});

test("stop clears timers and listener", () => {
  const h = makeEnv();
  const stop = startVisibilityPoller({
    run: () => undefined,
    visibleMs: 100,
    hiddenMs: 100,
    env: h.env,
  });
  stop();
  assert.equal(h.pendingTimers(), 0);
  assert.equal(h.hasListener(), false);
});
