// Pure, framework-free helpers that drive the project/workspace view's
// explicit load-status state machine. Extracted from view-client.tsx so the
// behaviour (what a given /api/database response means, and which UI state the
// (databaseState, coreLoadStatus) pair implies) is unit-testable without
// rendering the 8k-line client component.

export type CoreLoadStatus = "loading" | "loaded" | "error";

/**
 * Outcome of a single `/api/database` response, classified in the same order
 * the client fetch evaluates it. Only `"ok"` carries a usable payload; every
 * other non-`"unauthorized"` value is a failure that must leave the prior
 * `databaseState` untouched (never written to an empty placeholder).
 */
export type DatabaseResponseOutcome =
  | "unauthorized" // HTTP 401 — redirect to login
  | "error" // transport / HTTP failure (e.g. 504, 5xx, network abort)
  | "empty-response" // HTTP ok but no JSON body
  | "data-error" // HTTP ok JSON but `data.error` set
  | "invalid" // HTTP ok JSON but missing core collections
  | "ok"; // valid structure (collections may still be empty)

export function classifyDatabaseResponse(input: {
  ok: boolean;
  status: number;
  data: unknown;
}): DatabaseResponseOutcome {
  if (input.status === 401) return "unauthorized";
  if (!input.ok) return "error";
  if (input.data == null) return "empty-response";

  const data = input.data as {
    error?: unknown;
    tasks?: unknown;
    projects?: unknown;
    organizations?: unknown;
  };

  if (data.error) return "data-error";
  if (data.tasks && data.projects && data.organizations) return "ok";
  return "invalid";
}

/**
 * True for every outcome that should flip the core-load status to `"error"`
 * (i.e. a failure that is NOT a 401 redirect and NOT a success).
 */
export function isFailureOutcome(outcome: DatabaseResponseOutcome): boolean {
  return (
    outcome === "error" ||
    outcome === "empty-response" ||
    outcome === "data-error" ||
    outcome === "invalid"
  );
}

/**
 * Derive the two render-gating flags from the current data + core-load status.
 *
 * `isDataLoading` → show skeletons (true first load, nothing on screen yet).
 * `loadFailed`    → show an inline error + Retry (load failed, no data to show).
 *
 * Both require `hasData === false`: as soon as any real/cached data exists it
 * stays on screen, so a failed background refresh never blanks the view.
 */
export function deriveDataLoadFlags(input: {
  hasData: boolean;
  coreLoadStatus: CoreLoadStatus;
}): { isDataLoading: boolean; loadFailed: boolean } {
  return {
    isDataLoading: !input.hasData && input.coreLoadStatus === "loading",
    loadFailed: !input.hasData && input.coreLoadStatus === "error",
  };
}

/**
 * The genuine-empty ("No matching tasks or sections") state may only render
 * once a load has actually succeeded (or real data is present). While loading
 * or after a failure, an empty collection means "unknown", never "empty".
 */
export function shouldShowGenuineEmpty(input: {
  hasData: boolean;
  coreLoadStatus: CoreLoadStatus;
  collectionsEmpty: boolean;
}): boolean {
  return (
    input.collectionsEmpty &&
    (input.coreLoadStatus === "loaded" || input.hasData)
  );
}
