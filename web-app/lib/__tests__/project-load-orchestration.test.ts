/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import {
  createScopedLoadGuard,
  orchestrateViewLoad,
  sequenceDeferredMountFetch,
  type ScopedLoadGuard,
} from "../view/load-orchestration";
import { deriveDataLoadFlags } from "../view/load-status";

/**
 * A deferred promise + an event log so a test can control exactly when the
 * scoped fetch settles and assert the order of scoped vs monolith.
 */
function makeHarness() {
  const events: string[] = [];
  let resolveScoped: (() => void) | null = null;
  let rejectScoped: ((err: unknown) => void) | null = null;
  let scopedCalls = 0;
  let monolithCalls = 0;

  const runScoped = (projectId: string): Promise<void> => {
    scopedCalls += 1;
    events.push(`scoped:start:${projectId}`);
    return new Promise<void>((resolve, reject) => {
      resolveScoped = () => {
        events.push(`scoped:settle:${projectId}`);
        resolve();
      };
      rejectScoped = (err) => {
        events.push(`scoped:reject:${projectId}`);
        reject(err);
      };
    });
  };

  const runMonolith = () => {
    monolithCalls += 1;
    events.push("monolith");
  };

  return {
    events,
    runScoped,
    runMonolith,
    settleScoped: () => resolveScoped?.(),
    failScoped: (err: unknown = new Error("scoped boom")) => rejectScoped?.(err),
    get scopedCalls() {
      return scopedCalls;
    },
    get monolithCalls() {
      return monolithCalls;
    },
  };
}

// --- R1: scoped-first ordering on a project view -------------------------

test("project view: monolith is deferred until the scoped fetch settles", async () => {
  const h = makeHarness();
  const guard = createScopedLoadGuard();

  const done = orchestrateViewLoad({
    isProjectView: true,
    projectId: "p-1",
    guard,
    runScoped: h.runScoped,
    runMonolith: h.runMonolith,
  });

  // Let microtasks flush: scoped has started, monolith MUST NOT have run yet.
  await Promise.resolve();
  assert.deepEqual(h.events, ["scoped:start:p-1"]);
  assert.equal(h.monolithCalls, 0);

  // Once the scoped fetch settles, the monolith runs.
  h.settleScoped();
  await done;
  assert.deepEqual(h.events, ["scoped:start:p-1", "scoped:settle:p-1", "monolith"]);
  assert.equal(h.scopedCalls, 1);
  assert.equal(h.monolithCalls, 1);
});

// --- R2: exactly one scoped fetch per project navigation -----------------

test("project view: an identity-driven re-run reuses the scoped fetch, never re-fires it", async () => {
  const h = makeHarness();
  const guard = createScopedLoadGuard();

  const deps = {
    isProjectView: true,
    projectId: "p-1",
    guard,
    runScoped: h.runScoped,
    runMonolith: h.runMonolith,
  };

  // First effect run (mount).
  const first = orchestrateViewLoad(deps);
  await Promise.resolve();

  // Second effect run before the scoped fetch has settled (e.g. user?.id just
  // resolved). It must NOT start a second scoped fetch and must NOT race the
  // monolith ahead of the in-flight scoped fetch.
  const second = orchestrateViewLoad(deps);
  await Promise.resolve();

  assert.equal(h.scopedCalls, 1, "scoped fetch fired exactly once");
  assert.equal(h.monolithCalls, 0, "monolith still deferred behind the single scoped fetch");

  h.settleScoped();
  await Promise.all([first, second]);

  // Scoped fired once; the monolith ran once per effect run, both after settle.
  assert.equal(h.scopedCalls, 1);
  assert.equal(h.monolithCalls, 2);
  assert.equal(h.events.filter((e) => e === "scoped:start:p-1").length, 1);
  assert.equal(h.events[0], "scoped:start:p-1");
  assert.equal(h.events[1], "scoped:settle:p-1");
});

test("navigating to a different project resets the guard and fires a fresh scoped fetch", async () => {
  const h = makeHarness();
  const guard = createScopedLoadGuard();

  const a = orchestrateViewLoad({
    isProjectView: true,
    projectId: "p-1",
    guard,
    runScoped: h.runScoped,
    runMonolith: h.runMonolith,
  });
  await Promise.resolve();
  h.settleScoped();
  await a;

  const b = orchestrateViewLoad({
    isProjectView: true,
    projectId: "p-2",
    guard,
    runScoped: h.runScoped,
    runMonolith: h.runMonolith,
  });
  await Promise.resolve();
  h.settleScoped();
  await b;

  assert.equal(h.scopedCalls, 2);
  assert.equal(guard.projectId, "p-2");
  assert.deepEqual(h.events, [
    "scoped:start:p-1",
    "scoped:settle:p-1",
    "monolith",
    "scoped:start:p-2",
    "scoped:settle:p-2",
    "monolith",
  ]);
});

// --- R1/C1: a monolith failure after a successful scoped load keeps data --

test("a rejected scoped fetch still lets the monolith run (never blocks it)", async () => {
  const h = makeHarness();
  const guard: ScopedLoadGuard = createScopedLoadGuard();

  const done = orchestrateViewLoad({
    isProjectView: true,
    projectId: "p-1",
    guard,
    runScoped: h.runScoped,
    runMonolith: h.runMonolith,
  });
  await Promise.resolve();
  assert.equal(h.monolithCalls, 0);

  h.failScoped();
  await done; // must not throw
  assert.equal(h.monolithCalls, 1, "monolith runs even though the scoped fetch rejected");
});

test("scoped success then a monolith 504 keeps the painted body (no eviction)", () => {
  // Scoped fetch succeeded → body painted (databaseState populated, coreLoadStatus "loaded").
  let hasData = true;
  let coreLoadStatus: "loading" | "loaded" | "error" = "loaded";
  assert.deepEqual(deriveDataLoadFlags({ hasData, coreLoadStatus }), {
    isDataLoading: false,
    loadFailed: false,
  });

  // The later monolith core pass 504s → coreLoadStatus flips to "error", but the
  // scoped data is still on screen, so hasData stays true and the body is NOT
  // evicted (loadFailed requires no data).
  coreLoadStatus = "error";
  assert.deepEqual(deriveDataLoadFlags({ hasData, coreLoadStatus }), {
    isDataLoading: false,
    loadFailed: false,
  });
});

// --- R1 criterion 4: non-project views unchanged -------------------------

test("non-project view: the monolith fires immediately and no scoped fetch runs", async () => {
  const h = makeHarness();
  const guard = createScopedLoadGuard();

  await orchestrateViewLoad({
    isProjectView: false,
    projectId: null,
    guard,
    runScoped: h.runScoped,
    runMonolith: h.runMonolith,
  });

  assert.equal(h.scopedCalls, 0);
  assert.equal(h.monolithCalls, 1);
  assert.deepEqual(h.events, ["monolith"]);
});

// --- R5: email/supplies mount fetches are deferred behind the scoped fetch --

test("project view: a deferred mount fetch waits for the scoped fetch to settle", async () => {
  let kicked = false;
  let resolveScoped: () => void = () => {};
  const scopedSettle = new Promise<void>((resolve) => {
    resolveScoped = resolve;
  });

  const done = sequenceDeferredMountFetch({
    isProjectView: true,
    scopedSettle,
    kick: () => {
      kicked = true;
    },
  });

  // Microtasks flush: the kick MUST NOT have fired while the scoped fetch is
  // still in flight.
  await Promise.resolve();
  assert.equal(kicked, false, "kick deferred until the scoped fetch settles");

  resolveScoped();
  await done;
  assert.equal(kicked, true, "kick fires after the scoped fetch settles");
});

test("project view: a rejected scoped fetch still lets the deferred fetch fire", async () => {
  let kicked = false;
  // guard.settle is pre-caught in view-client, so it resolves (never rejects);
  // but defend against a raw rejection anyway.
  const scopedSettle = Promise.reject(new Error("scoped boom")).catch(
    () => {},
  ) as Promise<void>;

  await sequenceDeferredMountFetch({
    isProjectView: true,
    scopedSettle,
    kick: () => {
      kicked = true;
    },
  });
  assert.equal(kicked, true);
});

test("non-project view: a deferred mount fetch fires immediately (synchronously)", () => {
  let kicked = false;
  void sequenceDeferredMountFetch({
    isProjectView: false,
    scopedSettle: null,
    kick: () => {
      kicked = true;
    },
  });
  // No await: a non-project view must fire the fetch in the same tick, as before.
  assert.equal(kicked, true);
});

test("project view with no tracked scoped fetch fires immediately (server-seeded paint)", () => {
  let kicked = false;
  void sequenceDeferredMountFetch({
    isProjectView: true,
    scopedSettle: null,
    kick: () => {
      kicked = true;
    },
  });
  assert.equal(kicked, true);
});

test("a cancelled deferred fetch does not fire after the scoped fetch settles", async () => {
  let kicked = false;
  let cancelled = false;
  let resolveScoped: () => void = () => {};
  const scopedSettle = new Promise<void>((resolve) => {
    resolveScoped = resolve;
  });

  const done = sequenceDeferredMountFetch({
    isProjectView: true,
    scopedSettle,
    isCancelled: () => cancelled,
    kick: () => {
      kicked = true;
    },
  });

  cancelled = true; // effect cleanup ran (navigated away) before settle
  resolveScoped();
  await done;
  assert.equal(kicked, false, "kick suppressed after cancellation");
});
