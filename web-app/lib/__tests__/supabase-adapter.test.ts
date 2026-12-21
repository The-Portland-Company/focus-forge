/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { resolveVisibleProjectIds } from "../db/supabase-adapter";

test("resolveVisibleProjectIds keeps org-wide visibility when there are no explicit project memberships", () => {
  const result = resolveVisibleProjectIds({
    orgMemberships: [{ organization_id: "org-1", is_owner: false }],
    explicitProjects: [],
  });

  assert.equal(result.fullyVisibleOrganizationIds.has("org-1"), true);
  assert.deepEqual(Array.from(result.explicitProjectIds), []);
});

test("resolveVisibleProjectIds restricts non-owner org members to explicit project memberships", () => {
  const result = resolveVisibleProjectIds({
    orgMemberships: [{ organization_id: "org-1", is_owner: false }],
    explicitProjects: [{ id: "project-1", organization_id: "org-1" }],
  });

  assert.equal(result.fullyVisibleOrganizationIds.has("org-1"), false);
  assert.equal(result.explicitProjectIds.has("project-1"), true);
});

test("resolveVisibleProjectIds preserves org-wide visibility for org owners", () => {
  const result = resolveVisibleProjectIds({
    orgMemberships: [{ organization_id: "org-1", is_owner: true }],
    explicitProjects: [{ id: "project-1", organization_id: "org-1" }],
  });

  assert.equal(result.fullyVisibleOrganizationIds.has("org-1"), true);
  assert.equal(result.explicitProjectIds.has("project-1"), true);
});

// ---------------------------------------------------------------------------
// Multi-organization project ownership
// ---------------------------------------------------------------------------

import { isProjectVisible, SupabaseAdapter } from "../db/supabase-adapter";

test("resolveVisibleProjectIds counts a shared explicit project in EVERY owning org", () => {
  const result = resolveVisibleProjectIds({
    orgMemberships: [
      { organization_id: "org-a", is_owner: false },
      { organization_id: "org-b", is_owner: false },
    ],
    explicitProjects: [
      { id: "shared", organization_id: "org-a", organization_ids: ["org-a", "org-b"] },
    ],
  });
  // non-owner members of BOTH orgs are restricted to their explicit projects
  assert.equal(result.fullyVisibleOrganizationIds.has("org-a"), false);
  assert.equal(result.fullyVisibleOrganizationIds.has("org-b"), false);
  assert.equal(result.explicitProjectIds.has("shared"), true);
});

test("resolveVisibleProjectIds: legacy rows without organization_ids behave as before", () => {
  const result = resolveVisibleProjectIds({
    orgMemberships: [
      { organization_id: "org-a", is_owner: false },
      { organization_id: "org-b", is_owner: false },
    ],
    explicitProjects: [{ id: "p", organization_id: "org-a" }],
  });
  assert.equal(result.fullyVisibleOrganizationIds.has("org-a"), false);
  assert.equal(result.fullyVisibleOrganizationIds.has("org-b"), true);
});

test("isProjectVisible: visible through ANY fully-visible owning org", () => {
  const scope = {
    fullyVisibleOrganizationIds: new Set(["org-b"]),
    explicitProjectIds: new Set<string>(),
  };
  assert.equal(
    isProjectVisible({ id: "p", organization_id: "org-a", organization_ids: ["org-a", "org-b"] }, scope),
    true,
  );
  assert.equal(isProjectVisible({ id: "p", organization_id: "org-a" }, scope), false);
  assert.equal(
    isProjectVisible({ id: "p", organization_id: "org-a", organization_ids: ["org-a"] }, {
      ...scope,
      explicitProjectIds: new Set(["p"]),
    }),
    true,
  );
});

// Minimal in-memory PostgREST-ish fake (eq / in / is filters, thenable).
function fakeSupabase(tables: Record<string, any[]>, opts: { failEmbed?: boolean } = {}) {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    let selectStr = "";
    const q: any = {
      select(s: string) {
        selectStr = s;
        return q;
      },
      eq(col: string, v: any) {
        rows = rows.filter((r) => r[col] === v);
        return q;
      },
      in(col: string, vs: any[]) {
        rows = rows.filter((r) => vs.includes(r[col]));
        return q;
      },
      is(col: string, v: any) {
        rows = rows.filter((r) => (r[col] ?? null) === v);
        return q;
      },
      order() {
        return q;
      },
      range(from: number, to: number) {
        rows = rows.slice(from, to + 1);
        return q;
      },
      then(resolve: any, reject: any) {
        if (opts.failEmbed && table === "projects" && /project_organizations/.test(selectStr)) {
          return Promise.resolve({
            data: null,
            error: { code: "PGRST200", message: "Could not find a relationship between 'projects' and 'project_organizations' in the schema cache" },
          }).then(resolve, reject);
        }
        const out = rows.map((r) => {
          if (table === "projects" && !/project_organizations/.test(selectStr)) {
            const { project_organizations: _drop, ...rest } = r;
            return rest;
          }
          return r;
        });
        return Promise.resolve({ data: out, error: null }).then(resolve, reject);
      },
    };
    return q;
  };
  return { from };
}

function multiOrgTables() {
  const link = (project_id: string, organization_id: string, is_primary: boolean, role = "manager") => ({
    project_id, organization_id, is_primary, role,
  });
  const projects = [
    { id: "p-a-only", name: "A only", organization_id: "org-a", order_index: 1, deleted_at: null,
      project_organizations: [link("p-a-only", "org-a", true)].map(({ project_id: _p, ...l }) => ({ ...l, organization_id: l.organization_id })) },
    { id: "p-shared", name: "Shared", organization_id: "org-a", order_index: 2, deleted_at: null,
      project_organizations: [
        { organization_id: "org-a", is_primary: true, role: "manager" },
        { organization_id: "org-b", is_primary: false, role: "manager" },
      ] },
    { id: "p-b-only", name: "B only", organization_id: "org-b", order_index: 3, deleted_at: null,
      project_organizations: [{ organization_id: "org-b", is_primary: true, role: "manager" }] },
    { id: "p-c", name: "C only", organization_id: "org-c", order_index: 4, deleted_at: null,
      project_organizations: [{ organization_id: "org-c", is_primary: true, role: "manager" }] },
  ];
  return {
    projects,
    project_organizations: [
      link("p-a-only", "org-a", true),
      link("p-shared", "org-a", true),
      link("p-shared", "org-b", false),
      link("p-b-only", "org-b", true),
      link("p-c", "org-c", true),
    ],
    user_organizations: [] as any[],
    user_projects: [] as any[],
  };
}

test("getProjects: a member of ONLY the client org sees the shared project (and its org list) but not the primary org's other projects", async () => {
  const tables = multiOrgTables();
  tables.user_organizations = [{ user_id: "client-user", organization_id: "org-b", is_owner: false }];
  const adapter = new SupabaseAdapter(fakeSupabase(tables), "client-user");
  const projects = await adapter.getProjects();
  assert.deepEqual(projects.map((p: any) => p.id).sort(), ["p-b-only", "p-shared"]);
  const shared = projects.find((p: any) => p.id === "p-shared");
  assert.equal(shared.organizationId, "org-a");
  assert.deepEqual(shared.organizationIds, ["org-a", "org-b"]);
  assert.equal(shared.project_organizations, undefined, "raw embed must not leak into the payload");
});

test("getProjects: a member of the primary org sees the shared project once", async () => {
  const tables = multiOrgTables();
  tables.user_organizations = [{ user_id: "tpc-user", organization_id: "org-a", is_owner: true }];
  const adapter = new SupabaseAdapter(fakeSupabase(tables), "tpc-user");
  const projects = await adapter.getProjects();
  assert.deepEqual(projects.map((p: any) => p.id).sort(), ["p-a-only", "p-shared"]);
});

test("getProjects: a member of both orgs sees the shared project exactly once", async () => {
  const tables = multiOrgTables();
  tables.user_organizations = [
    { user_id: "u", organization_id: "org-a", is_owner: false },
    { user_id: "u", organization_id: "org-b", is_owner: false },
  ];
  const projects = await new SupabaseAdapter(fakeSupabase(tables), "u").getProjects();
  assert.deepEqual(projects.map((p: any) => p.id), ["p-a-only", "p-shared", "p-b-only"]);
});

test("getProjects: user in no org sees nothing; unrelated org never leaks the shared project", async () => {
  const tables = multiOrgTables();
  tables.user_organizations = [{ user_id: "c-user", organization_id: "org-c", is_owner: true }];
  const projects = await new SupabaseAdapter(fakeSupabase(tables), "c-user").getProjects();
  assert.deepEqual(projects.map((p: any) => p.id), ["p-c"]);
  const none = await new SupabaseAdapter(fakeSupabase(tables), "nobody").getProjects();
  assert.deepEqual(none, []);
});

test("getProjects(orgId): org view lists primary-owned AND shared-in projects", async () => {
  const tables = multiOrgTables();
  tables.user_organizations = [{ user_id: "client-user", organization_id: "org-b", is_owner: false }];
  const adapter = new SupabaseAdapter(fakeSupabase(tables), "client-user");
  const inB = await adapter.getProjects("org-b");
  assert.deepEqual(inB.map((p: any) => p.id).sort(), ["p-b-only", "p-shared"]);
  const inA = await adapter.getProjects("org-a");
  assert.deepEqual(inA, [], "org-a is not visible to a member of org-b only");
});

test("getProjects: non-owner client member with explicit access keeps the explicit-only restriction in the shared org", async () => {
  const tables = multiOrgTables();
  tables.user_organizations = [{ user_id: "limited", organization_id: "org-b", is_owner: false }];
  tables.user_projects = [{ user_id: "limited", project_id: "p-shared", is_owner: false }];
  const projects = await new SupabaseAdapter(fakeSupabase(tables), "limited").getProjects();
  // org-b is no longer "fully visible" for this user (explicit membership exists) -> p-b-only hidden
  assert.deepEqual(projects.map((p: any) => p.id), ["p-shared"]);
});

test("getProjects: falls back to single-org behaviour when project_organizations is not deployed", async () => {
  const tables = multiOrgTables();
  tables.project_organizations = undefined as any;
  tables.user_organizations = [{ user_id: "tpc-user", organization_id: "org-a", is_owner: true }];
  const projects = await new SupabaseAdapter(fakeSupabase(tables, { failEmbed: true }), "tpc-user").getProjects();
  assert.deepEqual(projects.map((p: any) => p.id).sort(), ["p-a-only", "p-shared"]);
  assert.deepEqual(projects.find((p: any) => p.id === "p-shared").organizationIds, ["org-a"]);
});

// ---------------------------------------------------------------------------
// R4: canAccessProject — the targeted single-project authorization that
// REPLACES the getProjects()-based IDOR gate in the scoped project-view route.
// It must agree with getProjects() exactly, deny-by-default, without loading
// the whole workspace.
// ---------------------------------------------------------------------------

test("canAccessProject: authorized via an explicit user_projects membership", async () => {
  const tables = multiOrgTables();
  tables.user_organizations = [{ user_id: "limited", organization_id: "org-b", is_owner: false }];
  tables.user_projects = [{ user_id: "limited", project_id: "p-shared", is_owner: false }];
  const adapter = new SupabaseAdapter(fakeSupabase(tables), "limited");
  assert.equal(await adapter.canAccessProject("p-shared"), true);
});

test("canAccessProject: authorized via org ownership", async () => {
  const tables = multiOrgTables();
  tables.user_organizations = [{ user_id: "owner", organization_id: "org-a", is_owner: true }];
  const adapter = new SupabaseAdapter(fakeSupabase(tables), "owner");
  assert.equal(await adapter.canAccessProject("p-a-only"), true);
  // owner of the primary org also reaches the shared project
  assert.equal(await adapter.canAccessProject("p-shared"), true);
});

test("canAccessProject: authorized via non-owner org membership with no explicit projects", async () => {
  const tables = multiOrgTables();
  tables.user_organizations = [{ user_id: "member", organization_id: "org-b", is_owner: false }];
  const adapter = new SupabaseAdapter(fakeSupabase(tables), "member");
  assert.equal(await adapter.canAccessProject("p-b-only"), true);
  // shared project owned (non-primary) by org-b is reachable too
  assert.equal(await adapter.canAccessProject("p-shared"), true);
});

test("canAccessProject: denied when the user has no membership in any owning org", async () => {
  const tables = multiOrgTables();
  tables.user_organizations = [{ user_id: "c-user", organization_id: "org-c", is_owner: true }];
  const adapter = new SupabaseAdapter(fakeSupabase(tables), "c-user");
  assert.equal(await adapter.canAccessProject("p-a-only"), false);
  assert.equal(await adapter.canAccessProject("p-shared"), false);
  assert.equal(await adapter.canAccessProject("p-b-only"), false);
  // a user in no org at all
  const none = new SupabaseAdapter(fakeSupabase(tables), "nobody");
  assert.equal(await none.canAccessProject("p-a-only"), false);
});

test("canAccessProject: denied for a non-existent project id", async () => {
  const tables = multiOrgTables();
  tables.user_organizations = [{ user_id: "owner", organization_id: "org-a", is_owner: true }];
  const adapter = new SupabaseAdapter(fakeSupabase(tables), "owner");
  assert.equal(await adapter.canAccessProject("does-not-exist"), false);
});

test("canAccessProject: denied for a soft-deleted project even to an org owner", async () => {
  const tables = multiOrgTables();
  tables.user_organizations = [{ user_id: "owner", organization_id: "org-a", is_owner: true }];
  const target = tables.projects.find((p: any) => p.id === "p-a-only") as any;
  target.deleted_at = "2026-01-01T00:00:00Z";
  const adapter = new SupabaseAdapter(fakeSupabase(tables), "owner");
  assert.equal(await adapter.canAccessProject("p-a-only"), false);
});

test("canAccessProject: a non-owner member restricted to explicit projects cannot reach a non-explicit project in the same org", async () => {
  // Mirrors getProjects()' restriction (see the explicit-only test above): a
  // non-owner member of org-b who holds an explicit membership in p-shared is
  // restricted to explicit projects in org-b, so p-b-only is NOT accessible.
  const tables = multiOrgTables();
  tables.user_organizations = [{ user_id: "limited", organization_id: "org-b", is_owner: false }];
  tables.user_projects = [{ user_id: "limited", project_id: "p-shared", is_owner: false }];
  const adapter = new SupabaseAdapter(fakeSupabase(tables), "limited");
  assert.equal(await adapter.canAccessProject("p-shared"), true);
  assert.equal(await adapter.canAccessProject("p-b-only"), false);
});

test("canAccessProject: agrees with getProjects() across the whole project set for several scopes", async () => {
  const allIds = ["p-a-only", "p-shared", "p-b-only", "p-c", "missing-id"];
  const scopes: Array<{ userId: string; orgs: any[]; projects?: any[] }> = [
    { userId: "owner-a", orgs: [{ organization_id: "org-a", is_owner: true }] },
    { userId: "member-b", orgs: [{ organization_id: "org-b", is_owner: false }] },
    {
      userId: "both",
      orgs: [
        { organization_id: "org-a", is_owner: false },
        { organization_id: "org-b", is_owner: false },
      ],
    },
    {
      userId: "limited-b",
      orgs: [{ organization_id: "org-b", is_owner: false }],
      projects: [{ project_id: "p-shared" }],
    },
    { userId: "owner-c", orgs: [{ organization_id: "org-c", is_owner: true }] },
    { userId: "orphan", orgs: [] },
  ];

  for (const scope of scopes) {
    const tables = multiOrgTables();
    tables.user_organizations = scope.orgs.map((o) => ({
      user_id: scope.userId,
      ...o,
    }));
    tables.user_projects = (scope.projects || []).map((p) => ({
      user_id: scope.userId,
      is_owner: false,
      ...p,
    }));
    const adapter = new SupabaseAdapter(fakeSupabase(tables), scope.userId);
    const visible = new Set(
      (await adapter.getProjects()).map((p: any) => p.id),
    );
    for (const id of allIds) {
      const expected = visible.has(id);
      assert.equal(
        await new SupabaseAdapter(fakeSupabase(tables), scope.userId).canAccessProject(id),
        expected,
        `canAccessProject(${id}) for ${scope.userId} should be ${expected}`,
      );
    }
  }
});

test("getTasksForProjectUnchecked: reads the project's tasks without the getProjects() gate", async () => {
  // A user with NO visibility (getTasks would return []) still gets the tasks
  // from getTasksForProjectUnchecked — the route must authorize separately via
  // canAccessProject before calling it.
  const tables = multiOrgTables();
  tables.user_organizations = [];
  (tables as any).tasks = [
    { id: "t1", project_id: "p-a-only", deleted_at: null, created_at: "2026-01-02" },
    { id: "t2", project_id: "p-b-only", deleted_at: null, created_at: "2026-01-01" },
  ];
  (tables as any).profiles = [];
  const adapter = new SupabaseAdapter(fakeSupabase(tables), "nobody");
  assert.deepEqual(await adapter.getTasks("p-a-only"), []); // gated: no access
  const unchecked = await adapter.getTasksForProjectUnchecked("p-a-only");
  assert.deepEqual(unchecked.map((t: any) => t.id), ["t1"]);
});
