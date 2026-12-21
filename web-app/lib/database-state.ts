import type { Database } from "@/lib/types";

/** Union two collections by `id`, with `next` entries winning on a collision
 *  and every `previous` entry that `next` does not mention preserved. Used by
 *  the partial-scope merge so a single-project payload never evicts rows that
 *  belong to other projects (the sidebar needs all-project task counts). */
function unionById<T extends { id?: string | null }>(
  previous: readonly T[] | undefined,
  next: readonly T[] | undefined,
): T[] {
  const byId = new Map<string, T>();
  const extras: T[] = [];
  for (const item of previous ?? []) {
    if (item && item.id != null) byId.set(String(item.id), item);
    else extras.push(item);
  }
  for (const item of next ?? []) {
    if (item && item.id != null) byId.set(String(item.id), item);
    else extras.push(item);
  }
  return [...byId.values(), ...extras];
}

export function mergeDatabasePayload(
  previous: Database | null,
  next: Database,
  options: {
    preserveInboxItems?: boolean;
    preserveEmailData?: boolean;
    // When true, `next` is a SCOPED/partial payload (e.g. one project's tasks,
    // goals and sections from the fast per-project prefetch). Its collections
    // are UNIONED into `previous` by id — they never replace/evict the rest of
    // `previous` (other projects' tasks, the full project/org lists, etc.).
    partial?: boolean;
  } = {},
): Database {
  // A server-seeded payload can omit email-related collections (they're loaded
  // client-side later). Normalize them to arrays so views that map/reduce over
  // database.mailboxes / database.inboxItems never crash on `undefined`.
  next = {
    ...next,
    mailboxes: next.mailboxes ?? [],
    inboxItems: next.inboxItems ?? [],
  };

  // Partial-scope merge: fold the scoped payload's tasks/goals/sections into
  // the existing database without touching any other collection. With no prior
  // data the scoped payload stands alone (still a valid, fully-arrayed shape).
  if (options.partial && previous) {
    return {
      ...previous,
      tasks: unionById(previous.tasks, next.tasks),
      goals: unionById(previous.goals, next.goals),
      sections: unionById(previous.sections, next.sections),
    };
  }
  if (options.partial) {
    return next;
  }

  const shouldPreserveInboxItems =
    (options.preserveInboxItems || options.preserveEmailData) &&
    previous &&
    previous.inboxItems.length > 0 &&
    next.inboxItems.length === 0;

  if (options.preserveEmailData && previous) {
    return {
      ...next,
      mailboxes: previous.mailboxes,
      inboxItems: shouldPreserveInboxItems
        ? previous.inboxItems
        : next.inboxItems,
      emailRules: previous.emailRules,
      summaryProfiles: previous.summaryProfiles,
      ruleStats: previous.ruleStats,
      quarantineCount: shouldPreserveInboxItems
        ? previous.quarantineCount
        : next.quarantineCount,
      sentCount: previous.sentCount,
    };
  }

  if (
    !options.preserveInboxItems ||
    !previous ||
    previous.inboxItems.length === 0 ||
    next.inboxItems.length > 0
  ) {
    return next;
  }

  return {
    ...next,
    inboxItems: previous.inboxItems,
    quarantineCount: previous.quarantineCount,
  };
}
