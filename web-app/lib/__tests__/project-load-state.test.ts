/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyDatabaseResponse,
  deriveDataLoadFlags,
  isFailureOutcome,
  shouldShowGenuineEmpty,
} from "../view/load-status";

// --- classifyDatabaseResponse -------------------------------------------

test("504 (and other non-ok responses) classify as a retryable failure", () => {
  const outcome = classifyDatabaseResponse({ ok: false, status: 504, data: null });
  assert.equal(outcome, "error");
  assert.equal(isFailureOutcome(outcome), true);
});

test("401 classifies as unauthorized, not a failure", () => {
  const outcome = classifyDatabaseResponse({ ok: false, status: 401, data: null });
  assert.equal(outcome, "unauthorized");
  assert.equal(isFailureOutcome(outcome), false);
});

test("ok 200 with a non-JSON (null) body is an empty-response failure", () => {
  const outcome = classifyDatabaseResponse({ ok: true, status: 200, data: null });
  assert.equal(outcome, "empty-response");
  assert.equal(isFailureOutcome(outcome), true);
});

test("ok 200 with data.error is a data-error failure", () => {
  const outcome = classifyDatabaseResponse({
    ok: true,
    status: 200,
    data: { error: "boom" },
  });
  assert.equal(outcome, "data-error");
  assert.equal(isFailureOutcome(outcome), true);
});

test("ok 200 missing core collections is an invalid-structure failure", () => {
  const outcome = classifyDatabaseResponse({
    ok: true,
    status: 200,
    data: { tasks: [] }, // no projects/organizations
  });
  assert.equal(outcome, "invalid");
  assert.equal(isFailureOutcome(outcome), true);
});

test("success WITH tasks classifies ok", () => {
  const outcome = classifyDatabaseResponse({
    ok: true,
    status: 200,
    data: {
      tasks: [{ id: "t-1" }],
      projects: [{ id: "p-1" }],
      organizations: [{ id: "o-1" }],
    },
  });
  assert.equal(outcome, "ok");
  assert.equal(isFailureOutcome(outcome), false);
});

test("success EMPTY (collections present but empty arrays) still classifies ok", () => {
  // Empty arrays are truthy, so a genuinely-empty workspace is a successful
  // load, never a failure — this is how 'empty' becomes a real state.
  const outcome = classifyDatabaseResponse({
    ok: true,
    status: 200,
    data: { tasks: [], projects: [], organizations: [] },
  });
  assert.equal(outcome, "ok");
});

// --- deriveDataLoadFlags: loading / empty / error → skeleton / empty / error

test("no data + loading → isDataLoading (skeleton), not loadFailed", () => {
  const flags = deriveDataLoadFlags({ hasData: false, coreLoadStatus: "loading" });
  assert.deepEqual(flags, { isDataLoading: true, loadFailed: false });
});

test("no data + error → loadFailed (error+Retry), not isDataLoading", () => {
  const flags = deriveDataLoadFlags({ hasData: false, coreLoadStatus: "error" });
  assert.deepEqual(flags, { isDataLoading: false, loadFailed: true });
});

test("no data + loaded → neither flag (genuine empty can render)", () => {
  const flags = deriveDataLoadFlags({ hasData: false, coreLoadStatus: "loaded" });
  assert.deepEqual(flags, { isDataLoading: false, loadFailed: false });
});

test("data present always suppresses both skeleton and error (failed refresh keeps data up)", () => {
  for (const coreLoadStatus of ["loading", "error", "loaded"] as const) {
    const flags = deriveDataLoadFlags({ hasData: true, coreLoadStatus });
    assert.deepEqual(flags, { isDataLoading: false, loadFailed: false });
  }
});

// --- shouldShowGenuineEmpty ----------------------------------------------

test("genuine-empty renders only once loaded (or data present), never while loading/failed", () => {
  // Empty + still loading → NOT empty (unknown).
  assert.equal(
    shouldShowGenuineEmpty({
      hasData: false,
      coreLoadStatus: "loading",
      collectionsEmpty: true,
    }),
    false,
  );
  // Empty + failed → NOT empty (unknown).
  assert.equal(
    shouldShowGenuineEmpty({
      hasData: false,
      coreLoadStatus: "error",
      collectionsEmpty: true,
    }),
    false,
  );
  // Empty + loaded → genuinely empty.
  assert.equal(
    shouldShowGenuineEmpty({
      hasData: false,
      coreLoadStatus: "loaded",
      collectionsEmpty: true,
    }),
    true,
  );
  // Non-empty + loaded → not the empty state.
  assert.equal(
    shouldShowGenuineEmpty({
      hasData: true,
      coreLoadStatus: "loaded",
      collectionsEmpty: false,
    }),
    false,
  );
});
