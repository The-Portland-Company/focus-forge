/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { mergeDatabasePayload } from "../database-state";

test("mergeDatabasePayload preserves inbox items when a deferred payload omits them", () => {
  const previous = {
    inboxItems: [{ id: "thread-1" }],
    quarantineCount: 3,
    tasks: [],
    projects: [],
    organizations: [],
  } as any;

  const next = {
    inboxItems: [],
    quarantineCount: 0,
    tasks: [],
    projects: [],
    organizations: [],
  } as any;

  const merged = mergeDatabasePayload(previous, next, {
    preserveInboxItems: true,
  });

  assert.deepEqual(merged.inboxItems, previous.inboxItems);
  assert.equal(merged.quarantineCount, 3);
});

test("mergeDatabasePayload uses fresh inbox items when they are present", () => {
  const previous = {
    inboxItems: [{ id: "thread-1" }],
    quarantineCount: 1,
    tasks: [],
    projects: [],
    organizations: [],
  } as any;

  const next = {
    inboxItems: [{ id: "thread-2" }],
    quarantineCount: 4,
    tasks: [],
    projects: [],
    organizations: [],
  } as any;

  const merged = mergeDatabasePayload(previous, next, {
    preserveInboxItems: true,
  });

  assert.deepEqual(merged.inboxItems, next.inboxItems);
  assert.equal(merged.quarantineCount, 4);
});

test("mergeDatabasePayload normalizes missing mailboxes/inboxItems to arrays", () => {
  // A server-seeded payload can omit email collections; the Today view maps/
  // reduces over database.mailboxes, so undefined here previously crashed it.
  const next = { tasks: [], projects: [], organizations: [] } as any;
  const merged = mergeDatabasePayload(null, next, {});
  assert.deepEqual(merged.mailboxes, []);
  assert.deepEqual(merged.inboxItems, []);
});

test("mergeDatabasePayload keeps provided mailboxes/inboxItems", () => {
  const next = {
    mailboxes: [{ id: "mb-1" }],
    inboxItems: [{ id: "t-1" }],
    tasks: [],
    projects: [],
    organizations: [],
  } as any;
  const merged = mergeDatabasePayload(null, next, {});
  assert.deepEqual(merged.mailboxes, [{ id: "mb-1" }]);
  assert.deepEqual(merged.inboxItems, [{ id: "t-1" }]);
});

test("partial-scope merge UNIONS scoped tasks and never evicts other projects' tasks", () => {
  // The sidebar needs all-project task counts, so a per-project prefetch must
  // fold ONLY its own project's tasks/goals/sections in — leaving every other
  // project's rows (and every non-merged collection) untouched.
  const previous = {
    users: [{ id: "u-1" }],
    organizations: [{ id: "org-1" }],
    projects: [{ id: "p-1" }, { id: "p-2" }],
    tasks: [
      { id: "t-a", projectId: "p-1" },
      { id: "t-b", projectId: "p-2" }, // another project's task
    ],
    sections: [{ id: "s-1", projectId: "p-2" }],
    goals: [{ id: "g-1", projectId: "p-2" }],
    inboxItems: [{ id: "inbox-1" }],
    mailboxes: [{ id: "mb-1" }],
    quarantineCount: 2,
  } as any;

  const scoped = {
    // Fresh copy of p-1's task (updated) + a new p-1 task; p-2 absent.
    tasks: [
      { id: "t-a", projectId: "p-1", name: "updated" },
      { id: "t-c", projectId: "p-1" },
    ],
    sections: [{ id: "s-2", projectId: "p-1" }],
    goals: [{ id: "g-2", projectId: "p-1" }],
    projects: [],
    organizations: [],
  } as any;

  const merged = mergeDatabasePayload(previous, scoped, { partial: true });

  // Other project's task survives; scoped task wins on id collision; new one added.
  const taskIds = merged.tasks.map((t: any) => t.id).sort();
  assert.deepEqual(taskIds, ["t-a", "t-b", "t-c"]);
  assert.equal(
    merged.tasks.find((t: any) => t.id === "t-a")?.name,
    "updated",
  );
  assert.ok(
    merged.tasks.some((t: any) => t.id === "t-b"),
    "other project's task must not be evicted",
  );

  // Sections + goals unioned likewise.
  assert.deepEqual(
    merged.sections.map((s: any) => s.id).sort(),
    ["s-1", "s-2"],
  );
  assert.deepEqual(
    (merged.goals ?? []).map((g: any) => g.id).sort(),
    ["g-1", "g-2"],
  );

  // Every non-merged collection is preserved verbatim from `previous`.
  assert.deepEqual(merged.projects, previous.projects);
  assert.deepEqual(merged.organizations, previous.organizations);
  assert.deepEqual(merged.users, previous.users);
  assert.deepEqual(merged.inboxItems, previous.inboxItems);
  assert.deepEqual(merged.mailboxes, previous.mailboxes);
  assert.equal(merged.quarantineCount, 2);
});

test("partial-scope merge with no prior data stands the scoped payload alone", () => {
  const scoped = {
    tasks: [{ id: "t-a", projectId: "p-1" }],
    sections: [],
    goals: [],
    projects: [],
    organizations: [],
  } as any;
  const merged = mergeDatabasePayload(null, scoped, { partial: true });
  assert.deepEqual(merged.tasks, scoped.tasks);
  // mailboxes/inboxItems still normalized to arrays.
  assert.deepEqual(merged.mailboxes, []);
  assert.deepEqual(merged.inboxItems, []);
});
