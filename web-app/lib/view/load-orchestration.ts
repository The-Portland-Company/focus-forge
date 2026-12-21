// Pure, framework-free orchestration of a view's initial data load. Extracted
// from view-client.tsx so the two behaviours that matter for perf — scoped-first
// sequencing on project views, and firing the scoped fetch exactly once per
// project navigation — are unit-testable without rendering the 8k-line client.
//
// Why sequencing matters (cycle-2 regression): the monolithic /api/database
// read walks every project and paginates up to 2000 tasks, saturating the
// PostgREST pool. When the fast per-project fetch is fired CONCURRENTLY with it,
// the fast path queues behind the monolith and first paint is starved (~12s).
// So on a project view we fire the scoped fetch first and defer the monolith
// until it SETTLES. Non-project views keep firing the monolith immediately.

/**
 * Single-slot guard for the per-project scoped fetch. Held by the client in a
 * ref. `projectId` records which project's scoped fetch is tracked, and
 * `settle` is that fetch's settle promise (resolves when it resolved OR failed).
 *
 * Single slot (not a history map) matches "one scoped request per project
 * navigation, reset when the viewed project id changes": navigating A → B fires
 * B; an unrelated dep change (identity/user resolving) that re-runs the effect
 * for the SAME project reuses the stored promise instead of re-firing.
 */
export interface ScopedLoadGuard {
  projectId: string | null;
  settle: Promise<void> | null;
}

export function createScopedLoadGuard(): ScopedLoadGuard {
  return { projectId: null, settle: null };
}

export interface OrchestrateViewLoadDeps {
  /** True for a `project-*` view. */
  isProjectView: boolean;
  /** The viewed project id, or null for non-project views. */
  projectId: string | null;
  /** Mutable single-slot guard (from a ref) de-duping the scoped fetch. */
  guard: ScopedLoadGuard;
  /**
   * Fire the scoped `/api/projects/[id]/view` fetch. It is expected to swallow
   * its own errors; the orchestrator additionally guards against a rejection so
   * a failed scoped fetch can never block the monolith.
   */
  runScoped: (projectId: string) => Promise<void>;
  /** Fire the monolithic `/api/database` core + email passes. */
  runMonolith: () => void;
}

/**
 * Orchestrate the initial load for one effect run.
 *
 * Project views:
 *  - Fire the scoped fetch exactly once per project id (guarded). A re-run for
 *    the same project (e.g. identity resolving) reuses the stored settle promise.
 *  - Defer the monolith until the scoped fetch has SETTLED (resolved or failed),
 *    so first paint is uncontended. This holds on re-runs too: if the scoped
 *    fetch is still in flight, the monolith waits for it rather than racing it.
 *
 * Non-project views:
 *  - Fire the monolith immediately (unchanged behaviour).
 *
 * The returned promise resolves once the monolith has been kicked off; callers
 * fire-and-forget it (`void orchestrateViewLoad(...)`).
 */
export async function orchestrateViewLoad(
  deps: OrchestrateViewLoadDeps,
): Promise<void> {
  if (deps.isProjectView && deps.projectId) {
    const projectId = deps.projectId;

    // Reset + fire only when this is a new project, or no scoped fetch is
    // tracked yet for it. Same-project re-runs fall through and reuse `settle`.
    if (deps.guard.projectId !== projectId || deps.guard.settle === null) {
      deps.guard.projectId = projectId;
      // `.catch` so a rejection never propagates to the awaited monolith kick.
      deps.guard.settle = Promise.resolve(deps.runScoped(projectId)).catch(
        () => {},
      );
    }

    // Defer the monolith until the (single) scoped fetch settles.
    await deps.guard.settle;
    deps.runMonolith();
    return;
  }

  // Non-project view: unchanged — fire the monolith immediately.
  deps.runMonolith();
}

/**
 * Sequence a non-essential global mount fetch (email inbox / task-links /
 * on-hand supplies) relative to the scoped project fetch (R5).
 *
 * On a `project-*` view these endpoints used to fire in the same tick as the
 * scoped `/api/projects/[id]/view` read and starve it on the Supabase session
 * pooler (the inbox read alone can take ~11s), which is why first paint varied
 * 1.8s→12s. So on a project view we defer their INITIAL kick until the scoped
 * fetch has SETTLED (resolved or failed); the badges/inbox still populate, just
 * after first project paint. When there is no scoped fetch to wait for
 * (`scopedSettle` is null — e.g. a server-seeded first paint, or the fetch was
 * never tracked), or on a non-project view, the kick fires immediately and
 * synchronously, exactly as before.
 *
 * Returns a promise that resolves once `kick` has run; callers fire-and-forget.
 */
export async function sequenceDeferredMountFetch(deps: {
  /** True for a `project-*` view. */
  isProjectView: boolean;
  /** The scoped fetch's settle promise (ScopedLoadGuard.settle), or null. */
  scopedSettle: Promise<void> | null;
  /** Whether the kick is still wanted when the settle resolves. */
  isCancelled?: () => boolean;
  /** Fire the deferred fetch. */
  kick: () => void;
}): Promise<void> {
  if (deps.isProjectView && deps.scopedSettle) {
    await deps.scopedSettle;
  }
  if (deps.isCancelled?.()) return;
  deps.kick();
}
