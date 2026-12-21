import { createClient } from "@/lib/supabase/server";
import { Database, DatabaseAdapter } from "./types";
import { getAdminClient } from "@/lib/supabase/admin";
import { normalizeTaskContentFields } from "@/lib/devnotes-meta";
import {
  clearUnauthenticatedFlag,
  completionBlocked,
  reconcileMetaOnUpdate,
  stampUnauthenticated,
  UnauthenticatedCompletionBlockedError,
} from "@/lib/devnotes-unauth";
import { writeAuditLog as writeAuditLogEntry } from "@/lib/audit/log";
import type { AuditLogEntry } from "@/lib/audit/log";
import {
  PROJECT_ORG_EMBED,
  isMissingProjectOrganizations,
  projectOrgIdsFromRow,
  projectOrgLinksFromRow,
  setProjectSharedOrganizations,
} from "@/lib/db/project-orgs";

type OrganizationInput = {
  name?: string;
  color?: string;
  description?: string | null;
  archived?: boolean;
  order?: number;
  order_index?: number;
  ownerId?: string | null;
  memberIds?: string[];
};

type OrganizationMembershipRow = {
  user_id: string;
  is_owner: boolean | null;
};

type ProjectInput = {
  name?: string;
  color?: string;
  description?: string | null;
  devnotesMeta?: string | null;
  devnotes_meta?: string | null;
  archived?: boolean;
  budget?: number | null;
  deadline?: string | null;
  startDate?: string | null;
  start_date?: string | null;
  endDate?: string | null;
  end_date?: string | null;
  goal?: string | null;
  mission?: string | null;
  isFavorite?: boolean;
  is_favorite?: boolean;
  showEnvIndicator?: boolean | null;
  show_env_indicator?: boolean | null;
  organizationId?: string;
  organization_id?: string;
  /** Full desired set of owning orgs (primary implied). Handled by the API layer, never written to projects. */
  organizationIds?: string[];
  organization_ids?: string[];
  order?: number;
  order_index?: number;
  todoistId?: string | null;
  todoist_id?: string | null;
  ownerId?: string | null;
  memberIds?: string[];
};

type ProjectMembershipRow = {
  user_id: string;
  is_owner: boolean | null;
};

type UserOrganizationScopeRow = {
  organization_id: string;
  is_owner: boolean | null;
};

type ProjectScopeRow = {
  id: string;
  /** PRIMARY owning org. */
  organization_id: string;
  /**
   * Every org that owns the project (primary included). Optional so legacy
   * callers/tests that only know the primary org keep working.
   */
  organization_ids?: string[];
};

export function resolveVisibleProjectIds({
  orgMemberships,
  explicitProjects,
}: {
  orgMemberships: UserOrganizationScopeRow[];
  explicitProjects: ProjectScopeRow[];
}) {
  const fullyVisibleOrganizationIds = new Set<string>();
  const explicitProjectIds = new Set<string>();
  const explicitProjectsByOrganization = new Map<string, string[]>();

  for (const project of explicitProjects) {
    explicitProjectIds.add(project.id);
    // A shared project is "explicit" in EVERY org that owns it: a non-owner
    // member of a client org that was given explicit project access is
    // restricted to explicit projects in that org, same as in the primary org.
    const owningOrgIds = new Set<string>(
      [project.organization_id, ...(project.organization_ids ?? [])].filter(Boolean),
    );
    for (const orgId of owningOrgIds) {
      const orgProjectIds = explicitProjectsByOrganization.get(orgId) || [];
      orgProjectIds.push(project.id);
      explicitProjectsByOrganization.set(orgId, orgProjectIds);
    }
  }

  for (const membership of orgMemberships) {
    const orgId = membership.organization_id;
    const hasExplicitProjects = explicitProjectsByOrganization.has(orgId);

    if (membership.is_owner || !hasExplicitProjects) {
      fullyVisibleOrganizationIds.add(orgId);
    }
  }

  return {
    fullyVisibleOrganizationIds,
    explicitProjectIds,
  };
}

/**
 * Pure visibility predicate for one project row: visible when the user has
 * explicit membership, or ANY of the project's orgs is fully visible to them.
 */
export function isProjectVisible(
  project: { id: string; organization_id: string | null; organization_ids?: string[] },
  scope: { fullyVisibleOrganizationIds: Set<string>; explicitProjectIds: Set<string> },
) {
  if (scope.explicitProjectIds.has(project.id)) return true;
  const orgIds = new Set<string>(
    [project.organization_id, ...(project.organization_ids ?? [])].filter(
      (id): id is string => Boolean(id),
    ),
  );
  for (const orgId of orgIds) {
    if (scope.fullyVisibleOrganizationIds.has(orgId)) return true;
  }
  return false;
}

export class SupabaseAdapter implements DatabaseAdapter {
  private supabase: any;
  private userId: string;

  // Instance-scoped memoization. A single loadDatabase() call invokes
  // getOrganizations() + getProjects() + getTasks() (which itself calls
  // getProjects() again), each of which independently re-queried
  // user_organizations / user_projects. One adapter == one consistent load, so
  // we cache these membership reads and the no-arg getProjects() result on the
  // instance. This collapses ~3x user_organizations + ~2x user_projects reads
  // per load down to one each.
  private _orgMembershipsPromise: Promise<
    Array<{ organization_id: string; is_owner: boolean | null }>
  > | null = null;
  private _userProjectIdsPromise: Promise<string[]> | null = null;
  private _projectsPromise: Promise<any[]> | null = null;

  constructor(supabase: any, userId: string) {
    this.supabase = supabase;
    this.userId = userId;
    console.log("🔧 SupabaseAdapter initialized with userId:", userId);
  }

  private getOrgMemberships() {
    if (!this._orgMembershipsPromise) {
      this._orgMembershipsPromise = (async () => {
        const { data, error } = await this.supabase
          .from("user_organizations")
          .select("organization_id,is_owner")
          .eq("user_id", this.userId);
        if (error) {
          // Don't cache failures.
          this._orgMembershipsPromise = null;
          throw error;
        }
        return (data || []) as Array<{
          organization_id: string;
          is_owner: boolean | null;
        }>;
      })();
    }
    return this._orgMembershipsPromise;
  }

  private getUserProjectIds() {
    if (!this._userProjectIdsPromise) {
      this._userProjectIdsPromise = (async () => {
        const { data, error } = await this.supabase
          .from("user_projects")
          .select("project_id")
          .eq("user_id", this.userId);
        if (error) {
          this._userProjectIdsPromise = null;
          throw error;
        }
        return ((data || []) as Array<{ project_id: string | null }>)
          .map((row) => row.project_id)
          .filter(Boolean) as string[];
      })();
    }
    return this._userProjectIdsPromise;
  }

  async getDatabase(): Promise<Database> {
    // This method is not used in Supabase adapter as we query directly
    throw new Error("getDatabase not implemented for Supabase adapter");
  }

  async saveDatabase(database: Database): Promise<void> {
    // This method is not used in Supabase adapter as we update directly
    throw new Error("saveDatabase not implemented for Supabase adapter");
  }

  // Organizations
  async getOrganizations(userId?: string) {
    const supabase = this.supabase;
    const targetUserId = userId || this.userId;

    console.log(
      "🔍 SupabaseAdapter.getOrganizations - Fetching for user:",
      targetUserId,
    );

    // Get organizations the user belongs to. Reuse the instance-cached
    // membership read when fetching for the adapter's own user.
    let userOrgs: Array<{ organization_id: string }> | null = null;
    let userOrgsError: any = null;
    if (targetUserId === this.userId) {
      try {
        userOrgs = await this.getOrgMemberships();
      } catch (error) {
        userOrgsError = error;
      }
    } else {
      const result = await supabase
        .from("user_organizations")
        .select("organization_id")
        .eq("user_id", targetUserId);
      userOrgs = result.data;
      userOrgsError = result.error;
    }

    console.log("📊 User organizations query result:", {
      userOrgs,
      userOrgsError,
      count: userOrgs?.length,
    });

    if (userOrgsError) {
      console.error("❌ Error fetching user organizations:", userOrgsError);
      return [];
    }

    if (!userOrgs || userOrgs.length === 0) {
      console.log("No organizations found for user");
      return [];
    }

    const orgIds = userOrgs.map(
      (uo: { organization_id: string }) => uo.organization_id,
    );
    console.log("📋 Organization IDs to fetch:", orgIds.length, "IDs");

    // Fetch the actual organizations
    const { data, error } = await supabase
      .from("organizations")
      .select("*")
      .in("id", orgIds)
      .is("deleted_at", null)
      .order("order_index");

    if (error) {
      console.error("Error fetching organizations:", error);
      throw error;
    }

    console.log("📊 Organizations fetched:", {
      count: data?.length,
      firstOrg: data?.[0]?.name,
    });

    return data || [];
  }

  async getOrganization(id: string) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("organizations")
      .select("*")
      .eq("id", id)
      .single();

    if (error) throw error;
    return data;
  }

  private normalizeOrganizationFields(input: OrganizationInput) {
    const payload: Record<string, unknown> = {};
    if (input.name !== undefined) payload.name = String(input.name).trim();
    if (input.color !== undefined) payload.color = input.color;
    if (input.description !== undefined)
      payload.description = input.description;
    if (input.archived !== undefined) payload.archived = input.archived;
    if (input.order !== undefined) payload.order_index = input.order;
    if (input.order_index !== undefined)
      payload.order_index = input.order_index;
    return payload;
  }

  private async syncOrganizationMembers(
    organizationId: string,
    memberIds?: string[],
    ownerId?: string | null,
  ) {
    const admin = getAdminClient();
    const { data: existingMemberships, error: existingMembershipsError } =
      await admin
        .from("user_organizations")
        .select("user_id,is_owner")
        .eq("organization_id", organizationId);

    if (existingMembershipsError) {
      throw existingMembershipsError;
    }

    const existingRows = (existingMemberships ||
      []) as OrganizationMembershipRow[];
    const existingOwnerIds = existingRows
      .filter((row) => Boolean(row.is_owner))
      .map((row) => row.user_id);

    const nextOwnerIds = ownerId
      ? [ownerId]
      : existingOwnerIds.length > 0
        ? existingOwnerIds
        : [this.userId];

    const nextMemberIds = new Set<string>([
      ...(Array.isArray(memberIds) ? memberIds : []),
      ...nextOwnerIds,
    ]);

    const desiredRows = Array.from(nextMemberIds).map((userId) => ({
      user_id: userId,
      organization_id: organizationId,
      is_owner: nextOwnerIds.includes(userId),
    }));

    if (desiredRows.length > 0) {
      const { error: upsertError } = await admin
        .from("user_organizations")
        .upsert(desiredRows, { onConflict: "user_id,organization_id" });

      if (upsertError) {
        throw upsertError;
      }
    }

    const removableUserIds = existingRows
      .map((row) => row.user_id)
      .filter((userId) => !nextMemberIds.has(userId));

    if (removableUserIds.length > 0) {
      const { error: deleteError } = await admin
        .from("user_organizations")
        .delete()
        .eq("organization_id", organizationId)
        .in("user_id", removableUserIds);

      if (deleteError) {
        throw deleteError;
      }
    }
  }

  async createOrganization(org: any) {
    const supabase = this.supabase;
    const organizationFields = this.normalizeOrganizationFields(org);
    const { data, error } = await supabase
      .from("organizations")
      .insert({
        ...organizationFields,
        archived: organizationFields.archived ?? false,
        order_index: organizationFields.order_index ?? 0,
      })
      .select()
      .single();

    if (error) throw error;
    await this.syncOrganizationMembers(
      data.id,
      Array.isArray(org?.memberIds) ? org.memberIds : [this.userId],
      org?.ownerId || this.userId,
    );
    return data;
  }

  async updateOrganization(id: string, updates: any) {
    const supabase = this.supabase;
    const organizationFields = this.normalizeOrganizationFields(updates || {});
    let data: any = null;

    if (Object.keys(organizationFields).length > 0) {
      const response = await supabase
        .from("organizations")
        .update(organizationFields)
        .eq("id", id)
        .select()
        .single();

      if (response.error) throw response.error;
      data = response.data;
    } else {
      data = await this.getOrganization(id);
    }

    if (updates?.memberIds !== undefined || updates?.ownerId !== undefined) {
      await this.syncOrganizationMembers(
        id,
        updates?.memberIds,
        updates?.ownerId,
      );
    }

    return data;
  }

  async deleteOrganization(id: string) {
    return this.softDeleteEntity("organization", id);
  }

  async deleteGoal(id: string) {
    return this.softDeleteEntity("goal", id);
  }

  // --- Versioning: soft delete / restore / purge / trash / history ---

  async softDeleteEntity(
    entityType: "organization" | "project" | "section" | "goal" | "task",
    id: string,
  ): Promise<{ batchId: string }> {
    const supabase = this.supabase;
    const { data, error } = await supabase.rpc("soft_delete_entity", {
      p_entity_type: entityType,
      p_entity_id: id,
    });

    if (error) throw error;
    return { batchId: data };
  }

  /**
   * Best-effort append to public.audit_logs via this adapter's authed,
   * RLS-scoped client. Never throws — an audit failure must not break the
   * caller's primary (already-completed) action. Defaults the actor to the
   * adapter's authed user when not supplied.
   */
  async writeAuditLog(
    entry: Omit<AuditLogEntry, "actorUserId"> & {
      actorUserId?: string | null;
    },
  ): Promise<void> {
    await writeAuditLogEntry(this.supabase, {
      ...entry,
      actorUserId:
        entry.actorUserId === undefined
          ? this.userId
          : entry.actorUserId,
    });
  }

  async restoreEntity(batchId: string): Promise<{ restored: number }> {
    const supabase = this.supabase;
    const { data, error } = await supabase.rpc("restore_entity", {
      p_batch_id: batchId,
    });

    if (error) throw error;
    return { restored: data };
  }

  async purgeEntity(
    entityType: "organization" | "project" | "section" | "goal" | "task",
    id: string,
  ) {
    const table = `${entityType === "organization" ? "organization" : entityType}s`;
    const supabase = this.supabase;
    const { error } = await supabase.from(table).delete().eq("id", id);

    if (error) throw error;
  }

  async getTrash() {
    const supabase = this.supabase;
    const [orgs, projects, sections, goals, tasks] = await Promise.all(
      ["organizations", "projects", "sections", "goals", "tasks"].map(
        async (table) => {
          const { data, error } = await supabase
            .from(table)
            .select("*")
            .not("deleted_at", "is", null)
            .order("deleted_at", { ascending: false });
          if (error) throw error;
          return data || [];
        },
      ),
    );

    return {
      organizations: orgs,
      projects,
      sections,
      goals,
      tasks,
    };
  }

  async getEntityHistory(entityType: string, entityId: string) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("entity_events")
      .select("*")
      .eq("entity_type", entityType)
      .eq("entity_id", entityId)
      .order("occurred_at", { ascending: true });

    if (error) throw error;
    return data || [];
  }

  async getScopeHistory(scope: {
    organizationId?: string;
    projectId?: string;
  }) {
    const supabase = this.supabase;
    let query = supabase
      .from("entity_events")
      .select("*")
      .order("occurred_at", { ascending: true })
      .limit(5000);

    if (scope.projectId) {
      query = query.eq("project_id", scope.projectId);
    } else if (scope.organizationId) {
      // Events carry the PRIMARY org; also include events of projects shared
      // into this org so its history timeline is complete.
      const sharedIds = (await this.getSharedInProjectIds([scope.organizationId])).slice(0, 200);
      query =
        sharedIds.length > 0
          ? query.or(
              `organization_id.eq.${scope.organizationId},project_id.in.(${sharedIds.join(",")})`,
            )
          : query.eq("organization_id", scope.organizationId);
    } else {
      throw new Error("organizationId or projectId required");
    }

    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  }

  // Projects
  private normalizeProjectFields(input: ProjectInput) {
    const payload: Record<string, unknown> = {};
    if (input.name !== undefined) payload.name = String(input.name).trim();
    if (input.color !== undefined) payload.color = input.color;
    if (input.description !== undefined)
      payload.description = input.description;
    if (input.devnotesMeta !== undefined)
      payload.devnotes_meta = input.devnotesMeta;
    if (input.devnotes_meta !== undefined)
      payload.devnotes_meta = input.devnotes_meta;
    if (input.archived !== undefined) payload.archived = input.archived;
    if (input.budget !== undefined) payload.budget = input.budget;
    if (input.deadline !== undefined) payload.deadline = input.deadline;
    if (input.startDate !== undefined) payload.start_date = input.startDate;
    if (input.start_date !== undefined) payload.start_date = input.start_date;
    if (input.endDate !== undefined) payload.end_date = input.endDate;
    if (input.end_date !== undefined) payload.end_date = input.end_date;
    if (input.goal !== undefined) payload.goal = input.goal;
    if (input.mission !== undefined) payload.mission = input.mission;
    if (input.isFavorite !== undefined) payload.is_favorite = input.isFavorite;
    if (input.is_favorite !== undefined)
      payload.is_favorite = input.is_favorite;
    if (input.showEnvIndicator !== undefined)
      payload.show_env_indicator = input.showEnvIndicator;
    if (input.show_env_indicator !== undefined)
      payload.show_env_indicator = input.show_env_indicator;
    if (input.organizationId !== undefined)
      payload.organization_id = input.organizationId;
    if (input.organization_id !== undefined)
      payload.organization_id = input.organization_id;
    if (input.order !== undefined) payload.order_index = input.order;
    if (input.order_index !== undefined)
      payload.order_index = input.order_index;
    if (input.todoistId !== undefined) payload.todoist_id = input.todoistId;
    if (input.todoist_id !== undefined) payload.todoist_id = input.todoist_id;
    return payload;
  }

  private async syncProjectMembers(
    projectId: string,
    memberIds?: string[],
    ownerId?: string | null,
  ) {
    const admin = getAdminClient();
    const { data: existingMemberships, error: existingMembershipsError } =
      await admin
        .from("user_projects")
        .select("user_id,is_owner")
        .eq("project_id", projectId);

    if (existingMembershipsError) {
      throw existingMembershipsError;
    }

    const existingRows = (existingMemberships || []) as ProjectMembershipRow[];
    const existingOwnerIds = existingRows
      .filter((row) => Boolean(row.is_owner))
      .map((row) => row.user_id);

    const nextOwnerIds = ownerId
      ? [ownerId]
      : existingOwnerIds.length > 0
        ? existingOwnerIds
        : [this.userId];

    const nextMemberIds = new Set<string>([
      ...(Array.isArray(memberIds) ? memberIds : []),
      ...nextOwnerIds,
    ]);

    const desiredRows = Array.from(nextMemberIds).map((userId) => ({
      user_id: userId,
      project_id: projectId,
      is_owner: nextOwnerIds.includes(userId),
    }));

    if (desiredRows.length > 0) {
      const { error: upsertError } = await admin
        .from("user_projects")
        .upsert(desiredRows, { onConflict: "user_id,project_id" });

      if (upsertError) {
        throw upsertError;
      }
    }

    const removableUserIds = existingRows
      .map((row) => row.user_id)
      .filter((userId) => !nextMemberIds.has(userId));

    if (removableUserIds.length > 0) {
      const { error: deleteError } = await admin
        .from("user_projects")
        .delete()
        .eq("project_id", projectId)
        .in("user_id", removableUserIds);

      if (deleteError) {
        throw deleteError;
      }
    }
  }

  // Map snake_case DB columns to the camelCase fields the frontend `Project`
  // type expects (mirrors the mapping getTasks() applies to task rows). The
  // raw snake_case fields are kept via the spread for backward compatibility.
  private mapProjectRow(project: any) {
    // Strip the raw embedded join rows; expose the camelCase view instead.
    const { project_organizations: _links, ...projectRest } = project;
    return {
      ...projectRest,
      organizationId: project.organization_id,
      organizationIds: projectOrgIdsFromRow(project),
      organizationLinks: projectOrgLinksFromRow(project),
      parentId: project.parent_id ?? null,
      locked: project.locked ?? false,
      lockSource: project.lock_source ?? null,
      isFavorite: project.is_favorite ?? false,
      showEnvIndicator: project.show_env_indicator ?? null,
      devnotesMeta: project.devnotes_meta ?? null,
      startDate: project.start_date ?? undefined,
      endDate: project.end_date ?? undefined,
      goal: project.goal ?? undefined,
      orderIndex: project.order_index,
      createdAt: project.created_at,
      updatedAt: project.updated_at,
      todoistId: project.todoist_id,
    };
  }

  async getProjects(organizationId?: string) {
    // Memoize the (common) no-arg call for the lifetime of this adapter
    // instance so getTasks()'s repeated getProjects() calls don't refetch.
    if (!organizationId) {
      if (!this._projectsPromise) {
        this._projectsPromise = this._getProjects().catch((error) => {
          this._projectsPromise = null;
          throw error;
        });
      }
      return this._projectsPromise;
    }
    return this._getProjects(organizationId);
  }

  /**
   * Runs a projects query with the project_organizations embed, transparently
   * retrying WITHOUT it when the table is not deployed yet (rollout safety).
   */
  private async selectProjects(
    build: (select: string) => PromiseLike<{ data: any[] | null; error: any }>,
  ) {
    const withOrgs = await build(`*, ${PROJECT_ORG_EMBED}`);
    if (withOrgs.error && isMissingProjectOrganizations(withOrgs.error)) {
      return build("*");
    }
    return withOrgs;
  }

  /** Project ids linked to `organizationIds` as a NON-primary org (i.e. shared in). */
  private async getSharedInProjectIds(organizationIds: string[]) {
    if (organizationIds.length === 0) return [] as string[];
    const { data, error } = await this.supabase
      .from("project_organizations")
      .select("project_id")
      .eq("is_primary", false)
      .in("organization_id", organizationIds);
    if (error) {
      if (!isMissingProjectOrganizations(error)) {
        console.error("Error fetching shared project links:", error);
      }
      return [] as string[];
    }
    return Array.from(
      new Set(((data || []) as Array<{ project_id: string }>).map((r) => r.project_id)),
    );
  }

  private async fetchProjectsByIds(ids: string[]) {
    const rows: any[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const { data, error } = await this.selectProjects((select) =>
        this.supabase
          .from("projects")
          .select(select)
          .in("id", chunk)
          .is("deleted_at", null)
          .order("order_index"),
      );
      if (error) throw error;
      rows.push(...(data || []));
    }
    return rows;
  }

  private async _getProjects(organizationId?: string) {
    const supabase = this.supabase;
    let orgMembershipsRaw: Array<{
      organization_id: string;
      is_owner: boolean | null;
    }>;
    let explicitProjectIds: string[];
    try {
      [orgMembershipsRaw, explicitProjectIds] = await Promise.all([
        this.getOrgMemberships(),
        this.getUserProjectIds(),
      ]);
    } catch (error) {
      console.error("Error fetching membership scope for projects:", error);
      return [];
    }

    let explicitProjects: ProjectScopeRow[] = [];
    if (explicitProjectIds.length > 0) {
      try {
        const rows: any[] = [];
        for (let i = 0; i < explicitProjectIds.length; i += 100) {
          const chunk = explicitProjectIds.slice(i, i + 100);
          const { data, error } = await this.selectProjects((select) =>
            select === "*"
              ? supabase.from("projects").select("id,organization_id").in("id", chunk)
              : supabase
                  .from("projects")
                  .select(`id,organization_id, ${PROJECT_ORG_EMBED}`)
                  .in("id", chunk),
          );
          if (error) throw error;
          rows.push(...(data || []));
        }
        explicitProjects = rows.map((row: any) => ({
          id: row.id,
          organization_id: row.organization_id,
          organization_ids: projectOrgIdsFromRow(row),
        }));
      } catch (explicitProjectsError) {
        console.error(
          "Error fetching explicit project scope rows:",
          explicitProjectsError,
        );
        return [];
      }
    }

    const scope = resolveVisibleProjectIds({
      orgMemberships: (orgMembershipsRaw || []) as UserOrganizationScopeRow[],
      explicitProjects,
    });
    const { fullyVisibleOrganizationIds, explicitProjectIds: explicitlyVisibleIds } = scope;

    if (organizationId) {
      // Projects of one org = owned by it (primary) + shared into it.
      const sharedIntoOrg = await this.getSharedInProjectIds([organizationId]);

      if (fullyVisibleOrganizationIds.has(organizationId)) {
        const { data, error } = await this.selectProjects((select) =>
          supabase
            .from("projects")
            .select(select)
            .eq("organization_id", organizationId)
            .is("deleted_at", null)
            .order("order_index"),
        );
        if (error) throw error;
        const primaryRows = data || [];
        const have = new Set(primaryRows.map((r: any) => r.id));
        const sharedRows = await this.fetchProjectsByIds(
          sharedIntoOrg.filter((id) => !have.has(id)),
        );
        return [...primaryRows, ...sharedRows]
          .sort((a: any, b: any) => (a.order_index ?? 0) - (b.order_index ?? 0))
          .map((row: any) => this.mapProjectRow(row));
      }

      const visibleIdsInOrganization = explicitProjects
        .filter((project) =>
          (project.organization_ids ?? [project.organization_id]).includes(organizationId),
        )
        .map((project) => project.id);

      if (visibleIdsInOrganization.length === 0) {
        return [];
      }

      const rows = await this.fetchProjectsByIds(visibleIdsInOrganization);
      return rows.map((row: any) => this.mapProjectRow(row));
    }

    const scopedOrganizationIds = Array.from(
      new Set([
        ...Array.from(fullyVisibleOrganizationIds),
        ...explicitProjects.map((project) => project.organization_id),
      ]),
    );

    // Projects shared INTO any org the user can see in full (non-primary links).
    const sharedInIds = await this.getSharedInProjectIds(
      Array.from(fullyVisibleOrganizationIds),
    );

    if (scopedOrganizationIds.length === 0 && sharedInIds.length === 0) {
      return [];
    }

    let primaryRows: any[] = [];
    if (scopedOrganizationIds.length > 0) {
      const { data, error } = await this.selectProjects((select) =>
        supabase
          .from("projects")
          .select(select)
          .in("organization_id", scopedOrganizationIds)
          .is("deleted_at", null)
          .order("order_index"),
      );
      if (error) throw error;
      primaryRows = data || [];
    }

    const have = new Set(primaryRows.map((r: any) => r.id));
    const sharedRows = await this.fetchProjectsByIds(
      sharedInIds.filter((id) => !have.has(id)),
    );

    const filteredProjects = [...primaryRows, ...sharedRows]
      .filter((project: any) =>
        isProjectVisible(
          {
            id: project.id,
            organization_id: project.organization_id,
            organization_ids: projectOrgIdsFromRow(project),
          },
          scope,
        ),
      )
      .sort((a: any, b: any) => (a.order_index ?? 0) - (b.order_index ?? 0));

    console.log("✅ Projects fetched:", filteredProjects.length);
    return filteredProjects.map((row: any) => this.mapProjectRow(row));
  }

  async getProject(id: string) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("projects")
      .select("*")
      .eq("id", id)
      .single();

    if (error) throw error;
    return data;
  }

  async createProject(project: any) {
    const supabase = this.supabase;
    const normalizedProject = this.normalizeProjectFields(project ?? {});
    const payload = {
      ...normalizedProject,
      name: String(normalizedProject.name || "").trim(),
      color: normalizedProject.color ?? "#6B7280",
      organization_id:
        normalizedProject.organization_id ??
        project?.organization_id ??
        project?.organizationId,
      is_favorite:
        normalizedProject.is_favorite ??
        project?.is_favorite ??
        project?.isFavorite ??
        false,
      archived: normalizedProject.archived ?? project?.archived ?? false,
      budget: normalizedProject.budget ?? project?.budget ?? null,
      deadline: normalizedProject.deadline ?? project?.deadline ?? null,
      order_index:
        normalizedProject.order_index ??
        project?.order_index ??
        project?.orderIndex ??
        0,
      todoist_id:
        normalizedProject.todoist_id ??
        project?.todoist_id ??
        project?.todoistId ??
        null,
    };

    if (!payload.name) {
      throw new Error("Project name is required");
    }

    if (!payload.organization_id) {
      throw new Error("organization_id is required");
    }

    const { data, error } = await supabase
      .from("projects")
      .insert(payload)
      .select()
      .single();

    if (error) throw error;
    await this.syncProjectMembers(
      data.id,
      Array.isArray(project?.memberIds) ? project.memberIds : [this.userId],
      project?.ownerId || this.userId,
    );
    return data;
  }

  async updateProject(id: string, updates: any) {
    const supabase = this.supabase;
    const projectFields = this.normalizeProjectFields(updates || {});
    let data: any = null;

    if (Object.keys(projectFields).length > 0) {
      const response = await supabase
        .from("projects")
        .update(projectFields)
        .eq("id", id)
        .select()
        .single();

      if (response.error) throw response.error;
      data = response.data;
    } else {
      data = await this.getProject(id);
    }

    if (updates?.memberIds !== undefined || updates?.ownerId !== undefined) {
      await this.syncProjectMembers(id, updates?.memberIds, updates?.ownerId);
    }

    return data;
  }

  /** De-dupes and verifies every id is a live organization; throws {status:400} otherwise. */
  async validateOrganizationIds(organizationIds: string[]) {
    const wanted = Array.from(new Set((organizationIds || []).filter(Boolean)));
    if (wanted.length === 0) return wanted;
    const { data: found, error } = await getAdminClient()
      .from("organizations")
      .select("id")
      .in("id", wanted)
      .is("deleted_at", null);
    if (error) throw error;
    const foundIds = new Set((found || []).map((r: { id: string }) => r.id));
    const missing = wanted.filter((id) => !foundIds.has(id));
    if (missing.length > 0) {
      const err: any = new Error(`Unknown organization(s): ${missing.join(", ")}`);
      err.status = 400;
      throw err;
    }
    return wanted;
  }

  /**
   * Replaces the ADDITIONAL owning organizations of a project (the primary org
   * is never changed here). Service-role write: the CALLER must already have
   * verified the actor administers the project's PRIMARY org (see
   * requireProjectAdmin().isPrimaryAdmin). Throws an Error carrying
   * `status` 400 for unknown/deleted orgs.
   */
  async setProjectOrganizations(
    projectId: string,
    organizationIds: string[],
    role: "manager" | "member" = "manager",
  ) {
    const admin = getAdminClient();
    const wanted = await this.validateOrganizationIds(organizationIds);
    return setProjectSharedOrganizations(admin, {
      projectId,
      organizationIds: wanted,
      role,
      actorUserId: this.userId,
    });
  }

  async deleteProject(id: string) {
    return this.softDeleteEntity("project", id);
  }

  /**
   * Targeted authorization for ONE project that mirrors the access rules of
   * getProjects() / resolveVisibleProjectIds() / isProjectVisible() EXACTLY,
   * using single indexed reads instead of loading the whole workspace. This is
   * the IDOR boundary for the scoped project-view route. Deny-by-default.
   *
   * Access is granted when EITHER:
   *  - the user has an explicit `user_projects` membership for this project, OR
   *  - the user belongs to an owning org (primary or shared, via
   *    `project_organizations`) that is "fully visible" to them — i.e. they are
   *    an owner of that org, or they hold no explicit project memberships in it
   *    (the same restriction resolveVisibleProjectIds() applies).
   *
   * A non-existent or soft-deleted project is denied (getProjects() never
   * returns deleted rows, so getTasks() returned [] for them).
   */
  async canAccessProject(projectId: string): Promise<boolean> {
    if (!projectId) return false;
    const supabase = this.supabase;

    // One project row (with its org links) + the user's membership scope, all
    // indexed, fetched together. We never load the whole project list here.
    const [projectResult, explicitProjectIds, orgMemberships] =
      await Promise.all([
        this.selectProjects((select) =>
          select === "*"
            ? supabase
                .from("projects")
                .select("id,organization_id")
                .eq("id", projectId)
                .is("deleted_at", null)
            : supabase
                .from("projects")
                .select(`id,organization_id, ${PROJECT_ORG_EMBED}`)
                .eq("id", projectId)
                .is("deleted_at", null),
        ),
        this.getUserProjectIds(),
        this.getOrgMemberships(),
      ]);

    if (projectResult.error) throw projectResult.error;
    const projectRow = (projectResult.data || [])[0];
    // Non-existent or soft-deleted project → deny (matches getProjects()).
    if (!projectRow) return false;

    // Explicit per-project membership always grants access (mirrors
    // scope.explicitProjectIds in isProjectVisible()).
    if (explicitProjectIds.includes(projectId)) return true;

    const owningOrgIds = projectOrgIdsFromRow(projectRow);
    const membershipByOrg = new Map(
      (orgMemberships || []).map(
        (m) => [m.organization_id, m] as const,
      ),
    );
    const memberOwningOrgs = owningOrgIds.filter((orgId) =>
      membershipByOrg.has(orgId),
    );
    if (memberOwningOrgs.length === 0) return false;

    // Owner of ANY owning org → that org is fully visible → access.
    if (
      memberOwningOrgs.some((orgId) =>
        Boolean(membershipByOrg.get(orgId)?.is_owner),
      )
    ) {
      return true;
    }

    // Non-owner member: an owning org is "fully visible" only when the user has
    // NO explicit project memberships in it (see resolveVisibleProjectIds()).
    // If every owning org the user belongs to has explicit projects, the user
    // is restricted to those explicit projects and cannot see this one.
    const orgsWithExplicitProjects = await this.getOrgsWithExplicitProjects();
    return memberOwningOrgs.some(
      (orgId) => !orgsWithExplicitProjects.has(orgId),
    );
  }

  /**
   * Owning orgs (primary + shared) of every project the user has an explicit
   * `user_projects` membership in. Mirrors the explicitProjectsByOrganization
   * keys resolveVisibleProjectIds() builds, using the same targeted reads as
   * _getProjects()'s explicit-scope fetch (no deleted_at filter, to match).
   */
  private async getOrgsWithExplicitProjects(): Promise<Set<string>> {
    const explicitProjectIds = await this.getUserProjectIds();
    const orgs = new Set<string>();
    if (explicitProjectIds.length === 0) return orgs;
    const supabase = this.supabase;
    for (let i = 0; i < explicitProjectIds.length; i += 100) {
      const chunk = explicitProjectIds.slice(i, i + 100);
      const { data, error } = await this.selectProjects((select) =>
        select === "*"
          ? supabase
              .from("projects")
              .select("id,organization_id")
              .in("id", chunk)
          : supabase
              .from("projects")
              .select(`id,organization_id, ${PROJECT_ORG_EMBED}`)
              .in("id", chunk),
      );
      if (error) throw error;
      for (const row of data || []) {
        for (const orgId of projectOrgIdsFromRow(row)) orgs.add(orgId);
      }
    }
    return orgs;
  }

  // Tasks
  async getTasks(projectId?: string) {
    // If fetching for a specific project, first verify user has access
    if (projectId) {
      const projects = await this.getProjects();
      const hasAccess = projects.some(
        (p: { id: string }) => p.id === projectId,
      );
      if (!hasAccess) {
        return [];
      }
    }
    return this.fetchTasks(projectId);
  }

  /**
   * Fetch a single project's tasks WITHOUT the whole-workspace getProjects()
   * access gate. The CALLER MUST have already authorized access to the project
   * (e.g. via canAccessProject()). Used by the scoped project-view route, which
   * does its own targeted authorization; never call with an unauthorized id.
   */
  async getTasksForProjectUnchecked(projectId: string) {
    return this.fetchTasks(projectId);
  }

  private async fetchTasks(projectId?: string) {
    const supabase = this.supabase;

    console.log("📋 Fetching tasks for user:", this.userId);
    const projects = projectId ? [] : await this.getProjects();
    const userProjectIds = projects.map((p: { id: string }) => p.id);
    // Smaller pages + lean select: nested embeds (tags/reminders/attachments/
    // profiles) were multi-joining a large tasks table and timing out PostgREST
    // (~30s+), which left the whole app on infinite skeletons.
    const pageSize = 200;
    let offset = 0;
    let allTasks: any[] = [];

    while (true) {
      let query = supabase
        .from("tasks")
        .select(
          "id,name,type,description,priority,completed,completed_at,completed_env,due_date,due_time,project_id,section_id,goal_id,parent_id,assigned_to,created_by,agent_name,agent_model,llm_provider,llm_model,llm_effort,created_at,updated_at,deleted_at,todoist_id,recurring_pattern,time_estimate,devnotes_meta,requires_hitl,todoist_order,is_supply,supply_quantity,supply_price,supply_vendor,supply_make,supply_model,supply_type,depends_on,source,source_url",
        )
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .range(offset, offset + pageSize - 1);

      if (projectId) {
        query = query.eq("project_id", projectId);
      } else if (userProjectIds.length > 0) {
        // Prefer project-scoped filter (indexable) over complex OR of assigned_to.
        query = query.in("project_id", userProjectIds);
      } else {
        query = query.eq("assigned_to", this.userId);
      }

      const { data, error } = await query;
      if (error) throw error;

      const batch = data || [];
      allTasks = allTasks.concat(batch);

      // Cap first paint load — do not page forever on huge workspaces.
      if (batch.length < pageSize || allTasks.length >= 2000) {
        break;
      }
      offset += pageSize;
    }

    console.log("✅ Tasks fetched:", allTasks.length);

    // Optional enrichment: assignee/creator names (single profiles query).
    const profileIds = Array.from(
      new Set(
        allTasks
          .flatMap((t: any) => [t.assigned_to, t.created_by])
          .filter(Boolean),
      ),
    ) as string[];
    const profileById = new Map<string, any>();
    if (profileIds.length > 0) {
      const { data: profiles } = await supabase
        .from("profiles")
        .select(
          "id, first_name, last_name, email, profile_color, profile_memoji",
        )
        .in("id", profileIds.slice(0, 200));
      for (const p of profiles || []) {
        profileById.set(p.id, p);
      }
    }

    // Transform the data to match the expected format
    return allTasks.map((task: any) => {
      const assignee = task.assigned_to
        ? profileById.get(task.assigned_to)
        : null;
      const creator = task.created_by
        ? profileById.get(task.created_by)
        : null;

      let assigneeName: string | null = null;
      let assigneeColor: string | null = null;
      let assigneeInitial: string | null = null;
      let assigneeMemoji: string | null = null;
      if (assignee) {
        const firstName = assignee.first_name || "";
        const lastName = assignee.last_name || "";
        assigneeName =
          `${firstName} ${lastName}`.trim() || assignee.email || null;
        assigneeColor = assignee.profile_color || null;
        assigneeInitial = firstName
          ? firstName.charAt(0).toUpperCase()
          : assignee.email
            ? assignee.email.charAt(0).toUpperCase()
            : null;
        assigneeMemoji = assignee.profile_memoji || null;
      }

      let creatorName: string | null = null;
      if (creator) {
        const firstName = creator.first_name || "";
        const lastName = creator.last_name || "";
        creatorName =
          `${firstName} ${lastName}`.trim() || creator.email || null;
      }

      return {
        ...task,
        // Map snake_case to camelCase for frontend compatibility
        type: task.type ?? "task",
        devnotesMeta: task.devnotes_meta,
        requiresHitl: task.requires_hitl ?? false,
        projectId: task.project_id,
        dueDate: task.due_date,
        dueTime: task.due_time,
        parentId: task.parent_id,
        sectionId: task.section_id,
        goalId: task.goal_id,
        assignedTo: task.assigned_to,
        assignedToName: assigneeName,
        assignedToColor: assigneeColor,
        assignedToInitial: assigneeInitial,
        assignedToMemoji: assigneeMemoji,
        createdBy: task.created_by,
        createdByName: creatorName,
        agentName: task.agent_name,
        agentModel: task.agent_model,
        llmProvider: task.llm_provider ?? null,
        llmModel: task.llm_model ?? null,
        llmEffort: task.llm_effort ?? null,
        completedAt: task.completed_at,
        completedEnv: task.completed_env ?? null,
        createdAt: task.created_at,
        updatedAt: task.updated_at,
        todoistId: task.todoist_id,
        recurringPattern: task.recurring_pattern,
        timeEstimate: task.time_estimate,
        isSupply: task.is_supply ?? false,
        supplyQuantity: task.supply_quantity,
        supplyPrice: task.supply_price,
        supplyVendor: task.supply_vendor,
        supplyMake: task.supply_make,
        supplyModel: task.supply_model,
        supplyType: task.supply_type,
        dependsOn: task.depends_on || [],
        snoozedUntil: task.snoozed_until,
        startDate: task.start_date,
        startTime: task.start_time,
        endDate: task.end_date,
        endTime: task.end_time,
        source: task.source ?? null,
        sourceUrl: task.source_url ?? null,
        // Tags/reminders/attachments loaded lazily elsewhere; empty keeps UI up.
        tags: [],
        tagBadges: [],
        reminders: [],
        attachments: [],
        files: [],
      };
    });
  }

  async getTask(id: string) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("tasks")
      .select(
        `
        *,
        tags:task_tags(tag:tags(*)),
        reminders(*),
        attachments(*),
        assignee:profiles!tasks_assigned_to_fkey(id, first_name, last_name, email, profile_color, profile_memoji),
        creator:profiles!tasks_created_by_fkey(id, first_name, last_name, email)
      `,
      )
      .eq("id", id)
      .single();

    if (error) throw error;

    // Construct assignee info from joined profile data
    let assigneeName: string | null = null;
    let assigneeColor: string | null = null;
    let assigneeInitial: string | null = null;
    let assigneeMemoji: string | null = null;
    if (data.assignee) {
      const firstName = data.assignee.first_name || "";
      const lastName = data.assignee.last_name || "";
      assigneeName =
        `${firstName} ${lastName}`.trim() || data.assignee.email || null;
      assigneeColor = data.assignee.profile_color || null;
      assigneeInitial = firstName
        ? firstName.charAt(0).toUpperCase()
        : data.assignee.email
          ? data.assignee.email.charAt(0).toUpperCase()
          : null;
      assigneeMemoji = data.assignee.profile_memoji || null;
    }

    let creatorName: string | null = null;
    if (data.creator) {
      const firstName = data.creator.first_name || "";
      const lastName = data.creator.last_name || "";
      creatorName =
        `${firstName} ${lastName}`.trim() || data.creator.email || null;
    }

    // Transform the data to match the expected format
    return {
      ...data,
      // Map snake_case to camelCase for frontend compatibility
      devnotesMeta: data.devnotes_meta,
      requiresHitl: data.requires_hitl ?? false,
      projectId: data.project_id,
      dueDate: data.due_date,
      dueTime: data.due_time,
      parentId: data.parent_id,
      sectionId: data.section_id,
      goalId: data.goal_id,
      assignedTo: data.assigned_to,
      assignedToName: assigneeName,
      assignedToColor: assigneeColor,
      assignedToInitial: assigneeInitial,
      assignedToMemoji: assigneeMemoji,
      createdBy: data.created_by,
      createdByName: creatorName,
      agentName: data.agent_name,
      agentModel: data.agent_model,
      llmProvider: data.llm_provider ?? null,
      llmModel: data.llm_model ?? null,
      llmEffort: data.llm_effort ?? null,
      completedAt: data.completed_at,
      completedEnv: data.completed_env ?? null,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
      todoistId: data.todoist_id,
      recurringPattern: data.recurring_pattern,
      orderIndex: data.order_index,
      timeEstimate: data.time_estimate,
      isSupply: data.is_supply ?? false,
      supplyQuantity: data.supply_quantity,
      supplyPrice: data.supply_price,
      supplyVendor: data.supply_vendor,
      supplyMake: data.supply_make,
      supplyModel: data.supply_model,
      supplyType: data.supply_type,
      dependsOn: data.depends_on || [],
      snoozedUntil: data.snoozed_until,
      startDate: data.start_date,
      startTime: data.start_time,
      endDate: data.end_date,
      endTime: data.end_time,
      source: data.source ?? null,
      sourceUrl: data.source_url ?? null,
      tags: data.tags?.map((t: any) => t.tag.id) || [],
      tagBadges:
        data.tags
          ?.map((t: any) => t.tag)
          .filter(
            (tag: any) =>
              tag && typeof tag.id === "string" && typeof tag.name === "string",
          ) || [],
      reminders: data.reminders || [],
      attachments: data.attachments || [],
      files: data.attachments || [],
    };
  }

  /**
   * `opts.unauthenticated` is the server's own decision (see
   * lib/devnotes-unauth.ts); it is the ONLY way the flag can be set. Any flag
   * fields in the incoming meta are discarded.
   */
  async createTask(task: any, opts?: { unauthenticated?: boolean }) {
    const supabase = this.supabase;
    // Extract relational fields handled separately
    const { tags, reminders, attachments, files, ...rawTaskData } = task;
    const normalizedTaskContent = normalizeTaskContentFields({
      description:
        rawTaskData.description === undefined
          ? undefined
          : rawTaskData.description,
      devnotesMeta:
        rawTaskData.devnotesMeta === undefined
          ? undefined
          : rawTaskData.devnotesMeta,
      devnotes_meta:
        rawTaskData.devnotes_meta === undefined
          ? undefined
          : rawTaskData.devnotes_meta,
    });
    if (rawTaskData.description !== undefined) {
      rawTaskData.description = normalizedTaskContent.description;
    }
    if (
      rawTaskData.devnotesMeta !== undefined ||
      rawTaskData.devnotes_meta !== undefined ||
      normalizedTaskContent.devnotesMeta
    ) {
      rawTaskData.devnotes_meta = normalizedTaskContent.devnotesMeta;
      delete rawTaskData.devnotesMeta;
    }
    if (typeof rawTaskData.devnotes_meta === "string") {
      rawTaskData.devnotes_meta = stampUnauthenticated(
        rawTaskData.devnotes_meta,
        opts?.unauthenticated === true,
      );
    }

    // Only these columns exist on the tasks table
    const allowedColumns = new Set([
      "name",
      "created_by",
      "description",
      "devnotes_meta",
      "requires_hitl",
      "due_date",
      "due_time",
      "priority",
      "deadline",
      "project_id",
      "assigned_to",
      "agent_name",
      "agent_model",
      "llm_provider",
      "llm_model",
      "llm_effort",
      "completed",
      "completed_at",
      "completed_env",
      "todoist_id",
      "recurring_pattern",
      "is_recurring",
      "parent_id",
      "indent",
      "section_id",
      "goal_id",
      "created_at",
      "updated_at",
      "todoist_assignee_id",
      "todoist_assigner_id",
      "todoist_child_order",
      "todoist_collapsed",
      "todoist_comment_count",
      "todoist_duration_amount",
      "todoist_duration_unit",
      "todoist_labels",
      "todoist_order",
      "todoist_sync_token",
      "todoist_url",
      "last_todoist_sync",
      "time_estimate",
      "is_supply",
      "supply_quantity",
      "supply_price",
      "supply_vendor",
      "supply_make",
      "supply_model",
      "supply_type",
      "snoozed_until",
      "start_date",
      "start_time",
      "end_date",
      "end_time",
      "depends_on",
      "sentry_issue_id",
      "sentry_org_slug",
      "type",
      "source",
      "source_url",
    ]);

    // Map camelCase fields to snake_case for Supabase
    const fieldMap: Record<string, string> = {
      devnotesMeta: "devnotes_meta",
      requiresHitl: "requires_hitl",
      projectId: "project_id",
      dueDate: "due_date",
      dueTime: "due_time",
      parentId: "parent_id",
      assignedTo: "assigned_to",
      agentName: "agent_name",
      agentModel: "agent_model",
      llmProvider: "llm_provider",
      llmModel: "llm_model",
      llmEffort: "llm_effort",
      createdBy: "created_by",
      completedAt: "completed_at",
      completedEnv: "completed_env",
      createdAt: "created_at",
      updatedAt: "updated_at",
      todoistId: "todoist_id",
      recurringPattern: "recurring_pattern",
      isRecurring: "is_recurring",
      sectionId: "section_id",
      goalId: "goal_id",
      lastTodoistSync: "last_todoist_sync",
      todoistOrder: "todoist_order",
      todoistLabels: "todoist_labels",
      todoistAssigneeId: "todoist_assignee_id",
      todoistAssignerId: "todoist_assigner_id",
      todoistCommentCount: "todoist_comment_count",
      todoistUrl: "todoist_url",
      todoistSyncToken: "todoist_sync_token",
      timeEstimate: "time_estimate",
      isSupply: "is_supply",
      supplyQuantity: "supply_quantity",
      supplyPrice: "supply_price",
      supplyVendor: "supply_vendor",
      supplyMake: "supply_make",
      supplyModel: "supply_model",
      supplyType: "supply_type",
      snoozedUntil: "snoozed_until",
      startDate: "start_date",
      startTime: "start_time",
      endDate: "end_date",
      endTime: "end_time",
      dependsOn: "depends_on",
      sentryIssueId: "sentry_issue_id",
      sentryOrgSlug: "sentry_org_slug",
      sourceUrl: "source_url",
    };

    const taskData: Record<string, any> = {};
    for (const [key, val] of Object.entries(rawTaskData)) {
      if (val === undefined) continue;
      const column = fieldMap[key] || key;
      if (!allowedColumns.has(column)) continue;
      taskData[column] = val;
    }

    // Stamp the creator from the acting user when not explicitly provided so
    // every task records who created it (mobile API, PAT/agent, and web app).
    if (taskData.created_by == null && this.userId) {
      taskData.created_by = this.userId;
    }

    // Subtasks inherit their parent's section/goal placement when the caller
    // didn't specify one. Without this a subtask created against a task that
    // lives in a section (or a goal-owned section) has null section_id/goal_id
    // and falls out of the grouped section/goal views entirely — it never
    // renders under its parent even though the parent is visible.
    if (
      taskData.parent_id &&
      taskData.section_id == null &&
      taskData.goal_id == null
    ) {
      const { data: parentTask } = await supabase
        .from("tasks")
        .select("section_id, goal_id")
        .eq("id", taskData.parent_id)
        .maybeSingle();
      if (parentTask) {
        if (parentTask.section_id != null) {
          taskData.section_id = parentTask.section_id;
        }
        if (parentTask.goal_id != null) {
          taskData.goal_id = parentTask.goal_id;
        }
      }
    }

    // Create the task
    const { data: newTask, error } = await supabase
      .from("tasks")
      .insert(taskData)
      .select()
      .single();

    if (error) throw error;

    // Add tags
    if (tags && tags.length > 0) {
      await supabase.from("task_tags").insert(
        tags.map((tagId: string) => ({
          task_id: newTask.id,
          tag_id: tagId,
        })),
      );
    }

    // Add reminders
    if (reminders && reminders.length > 0) {
      await supabase.from("reminders").insert(
        reminders.map((reminder: any) => ({
          ...reminder,
          task_id: newTask.id,
        })),
      );
    }

    // Add attachments
    if (attachments && attachments.length > 0) {
      await supabase.from("attachments").insert(
        attachments.map((attachment: any) => ({
          ...attachment,
          task_id: newTask.id,
        })),
      );
    }

    return this.getTask(newTask.id);
  }

  /**
   * `opts.clearUnauthenticatedBy` clears the "User Reported — Unauthenticated"
   * flag; callers must have verified the actor is a signed-in human. Without
   * it the stored flag is immutable here, and completing a flagged task throws
   * UnauthenticatedCompletionBlockedError.
   */
  async updateTask(
    id: string,
    updates: any,
    opts?: { clearUnauthenticatedBy?: string },
  ) {
    const supabase = this.supabase;
    const { tags, reminders, attachments, files, ...rawTaskData } = updates;
    const normalizedTaskContent = normalizeTaskContentFields({
      description:
        rawTaskData.description === undefined
          ? undefined
          : rawTaskData.description,
      devnotesMeta:
        rawTaskData.devnotesMeta === undefined
          ? undefined
          : rawTaskData.devnotesMeta,
      devnotes_meta:
        rawTaskData.devnotes_meta === undefined
          ? undefined
          : rawTaskData.devnotes_meta,
    });
    if (rawTaskData.description !== undefined) {
      rawTaskData.description = normalizedTaskContent.description;
    }
    if (
      rawTaskData.devnotesMeta !== undefined ||
      rawTaskData.devnotes_meta !== undefined ||
      normalizedTaskContent.devnotesMeta
    ) {
      rawTaskData.devnotes_meta = normalizedTaskContent.devnotesMeta;
      delete rawTaskData.devnotesMeta;
    }

    // Filter to only valid task columns
    const allowedColumns = new Set([
      "name",
      "description",
      "devnotes_meta",
      "requires_hitl",
      "due_date",
      "due_time",
      "priority",
      "deadline",
      "project_id",
      "assigned_to",
      "agent_name",
      "agent_model",
      "llm_provider",
      "llm_model",
      "llm_effort",
      "completed",
      "completed_at",
      "completed_env",
      "todoist_id",
      "recurring_pattern",
      "is_recurring",
      "parent_id",
      "indent",
      "section_id",
      "goal_id",
      "created_at",
      "updated_at",
      "todoist_assignee_id",
      "todoist_assigner_id",
      "todoist_child_order",
      "todoist_collapsed",
      "todoist_comment_count",
      "todoist_duration_amount",
      "todoist_duration_unit",
      "todoist_labels",
      "todoist_order",
      "todoist_sync_token",
      "todoist_url",
      "last_todoist_sync",
      "time_estimate",
      "is_supply",
      "supply_quantity",
      "supply_price",
      "supply_vendor",
      "supply_make",
      "supply_model",
      "supply_type",
      "snoozed_until",
      "start_date",
      "start_time",
      "end_date",
      "end_time",
      "depends_on",
      "type",
      "source",
      "source_url",
    ]);

    const fieldMap: Record<string, string> = {
      devnotesMeta: "devnotes_meta",
      requiresHitl: "requires_hitl",
      projectId: "project_id",
      dueDate: "due_date",
      dueTime: "due_time",
      parentId: "parent_id",
      assignedTo: "assigned_to",
      llmProvider: "llm_provider",
      llmModel: "llm_model",
      llmEffort: "llm_effort",
      completedAt: "completed_at",
      completedEnv: "completed_env",
      createdAt: "created_at",
      updatedAt: "updated_at",
      todoistId: "todoist_id",
      recurringPattern: "recurring_pattern",
      isRecurring: "is_recurring",
      sectionId: "section_id",
      goalId: "goal_id",
      lastTodoistSync: "last_todoist_sync",
      todoistOrder: "todoist_order",
      todoistLabels: "todoist_labels",
      todoistAssigneeId: "todoist_assignee_id",
      todoistAssignerId: "todoist_assigner_id",
      todoistCommentCount: "todoist_comment_count",
      todoistUrl: "todoist_url",
      todoistSyncToken: "todoist_sync_token",
      timeEstimate: "time_estimate",
      isSupply: "is_supply",
      supplyQuantity: "supply_quantity",
      supplyPrice: "supply_price",
      supplyVendor: "supply_vendor",
      supplyMake: "supply_make",
      supplyModel: "supply_model",
      supplyType: "supply_type",
      snoozedUntil: "snoozed_until",
      startDate: "start_date",
      startTime: "start_time",
      endDate: "end_date",
      endTime: "end_time",
      dependsOn: "depends_on",
      sourceUrl: "source_url",
    };

    const taskData: Record<string, any> = {};
    for (const [key, val] of Object.entries(rawTaskData)) {
      if (val === undefined) continue;
      const column = fieldMap[key] || key;
      if (allowedColumns.has(column)) taskData[column] = val;
    }

    // Unauthenticated-report flag: the stored flag can only change through
    // opts.clearUnauthenticatedBy, and a flagged task cannot be completed.
    if (
      taskData.completed === true ||
      taskData.devnotes_meta !== undefined ||
      opts?.clearUnauthenticatedBy
    ) {
      const { data: metaRow, error: metaError } = await supabase
        .from("tasks")
        .select("devnotes_meta")
        .eq("id", id)
        .maybeSingle();
      // Fail closed: if the stored flag cannot be read (error, or no row while
      // completing), refuse rather than let a flagged task through.
      if (metaError || (!metaRow && taskData.completed === true)) {
        throw new UnauthenticatedCompletionBlockedError();
      }
      const storedMeta: string | null = metaRow?.devnotes_meta ?? null;
      if (
        completionBlocked({
          completing: taskData.completed === true,
          existingMeta: storedMeta,
        })
      ) {
        throw new UnauthenticatedCompletionBlockedError();
      }
      if (taskData.devnotes_meta !== undefined) {
        taskData.devnotes_meta = reconcileMetaOnUpdate(
          taskData.devnotes_meta,
          storedMeta,
        );
      }
      if (opts?.clearUnauthenticatedBy && storedMeta) {
        taskData.devnotes_meta = clearUnauthenticatedFlag(
          taskData.devnotes_meta ?? storedMeta,
          opts.clearUnauthenticatedBy,
        );
      }
    }

    // Detect a not-completed -> completed transition so stakeholders get a
    // "task completed" email (threaded under the original "task created" one).
    // Checked before the write so we only fire on the actual transition.
    // Also pull the Sentry linkage + owner so a completion can resolve back the
    // linked Sentry issue (see below).
    let justCompleted = false;
    let priorRow:
      | {
          completed: boolean | null;
          sentry_issue_id: string | null;
          sentry_org_slug: string | null;
          created_by: string | null;
        }
      | null = null;
    if (taskData.completed === true) {
      const { data: prior } = await supabase
        .from("tasks")
        .select("completed, sentry_issue_id, sentry_org_slug, created_by")
        .eq("id", id)
        .maybeSingle();
      priorRow = prior || null;
      justCompleted = prior ? prior.completed !== true : false;
    }

    // completed_env two-step semantics. An explicit value (e.g. a promote to
    // 'production') is always honored. Otherwise: first completion defaults to
    // 'staging'; uncompleting clears it.
    if (taskData.completed === false) {
      taskData.completed_env = null;
    } else if (
      taskData.completed === true &&
      taskData.completed_env === undefined &&
      justCompleted
    ) {
      taskData.completed_env = "staging";
    }

    // Update the task
    if (Object.keys(taskData).length > 0) {
      const { error } = await supabase
        .from("tasks")
        .update(taskData)
        .eq("id", id);

      if (error) throw error;
    }

    if (justCompleted) {
      void (async () => {
        try {
          const { sendTaskCompletedNotification } = await import(
            "@/lib/task-notifications"
          );
          await sendTaskCompletedNotification({
            taskId: id,
            actorUserId: this.userId,
          });
        } catch (notifyError) {
          console.error("Failed to dispatch task completed notification", {
            taskId: id,
            error: notifyError,
          });
        }
      })();

      // Resolve-back: if this completed task is linked to a Sentry issue, mark
      // that issue resolved in Sentry. Runs after the task row write already
      // succeeded and is fully wrapped in try/catch so a Sentry failure never
      // breaks the task update.
      if (priorRow?.sentry_issue_id) {
        void (async () => {
          try {
            const ownerId = priorRow?.created_by || this.userId;
            const { data: profile } = await supabase
              .from("profiles")
              .select("sentry_auth_token, sentry_org_slug, sentry_base_url")
              .eq("id", ownerId)
              .maybeSingle();

            const token = profile?.sentry_auth_token;
            const orgSlug = priorRow?.sentry_org_slug || profile?.sentry_org_slug;
            if (!token || !orgSlug) return;

            const { SentryClient } = await import(
              "../services/sentry-client"
            );
            const client = new SentryClient({
              token,
              orgSlug,
              baseUrl: profile?.sentry_base_url || undefined,
            });
            await client.resolveIssue(priorRow.sentry_issue_id as string);
          } catch (resolveError) {
            console.warn("Failed to resolve linked Sentry issue", {
              taskId: id,
              error: resolveError,
            });
          }
        })();
      }
    }

    // Update tags if provided
    if (tags !== undefined) {
      // Remove existing tags
      await supabase.from("task_tags").delete().eq("task_id", id);

      // Add new tags
      if (tags.length > 0) {
        await supabase.from("task_tags").insert(
          tags.map((tagId: string) => ({
            task_id: id,
            tag_id: tagId,
          })),
        );
      }
    }

    // Update reminders if provided
    if (reminders !== undefined) {
      // Remove existing reminders
      await supabase.from("reminders").delete().eq("task_id", id);

      // Add new reminders
      if (reminders.length > 0) {
        await supabase.from("reminders").insert(
          reminders.map((reminder: any) => ({
            ...reminder,
            task_id: id,
          })),
        );
      }
    }

    // Update attachments if provided
    if (attachments !== undefined) {
      // Remove existing attachments
      await supabase.from("attachments").delete().eq("task_id", id);

      // Add new attachments
      if (attachments.length > 0) {
        await supabase.from("attachments").insert(
          attachments.map((attachment: any) => ({
            ...attachment,
            task_id: id,
          })),
        );
      }
    }

    return this.getTask(id);
  }

  async deleteTask(id: string) {
    return this.softDeleteEntity("task", id);
  }

  // Tags
  async getTags() {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("tags")
      .select("*")
      .order("name");

    if (error) throw error;
    return data || [];
  }

  async createTag(tag: any) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("tags")
      .insert(tag)
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  // Users
  async getUser(id: string) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", id)
      .single();

    if (error) throw error;

    // Map to match file-based user structure
    return {
      id: data.id,
      email: data.email,
      firstName: data.first_name || "",
      lastName: data.last_name || "",
      name:
        data.display_name ||
        `${data.first_name || ""} ${data.last_name || ""}`.trim() ||
        data.email,
      profileColor: data.profile_color,
      profileMemoji: data.profile_memoji,
      dateFormat: data.date_format || undefined,
      animationsEnabled: data.animations_enabled,
      dockBadgeEnabled: data.dock_badge_enabled,
      showEnvIndicator: data.show_env_indicator,
      aiModelChains: data.ai_model_chains,
      priorityColor: data.priority_color,
      emailDeleteUndoSeconds: data.email_delete_undo_seconds,
      dailyCapacityMinutes: data.daily_capacity_minutes,
      status: data.status || "active",
      invitedAt: data.invited_at || null,
      inviteToken: data.invite_token || null,
      inviteExpiresAt: data.invite_expires_at || null,
      role: data.role,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  async updateUser(id: string, updates: any) {
    const supabase = this.supabase;

    // Map from file-based structure to Supabase structure
    const supabaseUpdates: any = {};
    if (updates.firstName !== undefined)
      supabaseUpdates.first_name = updates.firstName;
    if (updates.lastName !== undefined)
      supabaseUpdates.last_name = updates.lastName;
    if (updates.profileColor !== undefined)
      supabaseUpdates.profile_color = updates.profileColor;
    if (updates.profileMemoji !== undefined)
      supabaseUpdates.profile_memoji = updates.profileMemoji;
    if (updates.animationsEnabled !== undefined)
      supabaseUpdates.animations_enabled = updates.animationsEnabled;
    if (updates.dockBadgeEnabled !== undefined)
      supabaseUpdates.dock_badge_enabled = updates.dockBadgeEnabled;
    if (updates.showEnvIndicator !== undefined)
      supabaseUpdates.show_env_indicator = updates.showEnvIndicator;
    if (updates.aiModelChains !== undefined)
      supabaseUpdates.ai_model_chains = updates.aiModelChains;
    if (updates.priorityColor !== undefined)
      supabaseUpdates.priority_color = updates.priorityColor;
    if (updates.emailDeleteUndoSeconds !== undefined)
      supabaseUpdates.email_delete_undo_seconds =
        updates.emailDeleteUndoSeconds;
    if (updates.dailyCapacityMinutes !== undefined)
      supabaseUpdates.daily_capacity_minutes = updates.dailyCapacityMinutes;
    if (updates.role !== undefined) supabaseUpdates.role = updates.role;

    const { data, error } = await supabase
      .from("profiles")
      .update(supabaseUpdates)
      .eq("id", id)
      .select()
      .single();

    if (error) throw error;

    // Map back to file-based structure
    return {
      id: data.id,
      email: data.email,
      firstName: data.first_name || "",
      lastName: data.last_name || "",
      profileColor: data.profile_color,
      profileMemoji: data.profile_memoji,
      animationsEnabled: data.animations_enabled,
      dockBadgeEnabled: data.dock_badge_enabled,
      showEnvIndicator: data.show_env_indicator,
      aiModelChains: data.ai_model_chains,
      priorityColor: data.priority_color,
      emailDeleteUndoSeconds: data.email_delete_undo_seconds,
      dailyCapacityMinutes: data.daily_capacity_minutes,
      role: data.role,
    };
  }

  // Batch operations
  async batchUpdateTasks(updateItems: { id: string; updates: any }[]) {
    const results = [];

    for (const { id, updates } of updateItems) {
      try {
        const result = await this.updateTask(id, updates);
        results.push(result);
      } catch (error) {
        console.error(`Error updating task ${id}:`, error);
      }
    }

    return results;
  }

  // Time Blocks
  async getTimeBlocks(startDate?: string, endDate?: string) {
    const supabase = this.supabase;
    let query = supabase
      .from("time_blocks")
      .select(
        `
        *,
        time_block_tasks (
          task_id,
          tasks (*)
        )
      `,
      )
      .eq("user_id", this.userId)
      .order("start_time", { ascending: true });

    if (startDate) {
      query = query.gte("start_time", startDate);
    }
    if (endDate) {
      query = query.lte("start_time", endDate);
    }

    const { data, error } = await query;

    if (error) throw error;

    // Transform the data to include tasks array
    return (data || []).map((block: any) => ({
      ...block,
      tasks:
        block.time_block_tasks?.map((tbt: any) => tbt.tasks).filter(Boolean) ||
        [],
    }));
  }

  async getTimeBlock(id: string) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("time_blocks")
      .select(
        `
        *,
        time_block_tasks (
          task_id,
          tasks (*)
        )
      `,
      )
      .eq("id", id)
      .single();

    if (error) throw error;

    return {
      ...data,
      tasks:
        data.time_block_tasks?.map((tbt: any) => tbt.tasks).filter(Boolean) ||
        [],
    };
  }

  async createTimeBlock(timeBlock: any) {
    const supabase = this.supabase;
    const { tasks, ...blockData } = timeBlock;

    // Create the time block
    const { data: blockResult, error: blockError } = await supabase
      .from("time_blocks")
      .insert({
        ...blockData,
        user_id: this.userId,
      })
      .select()
      .single();

    if (blockError) throw blockError;

    // Add task associations if provided
    if (tasks && tasks.length > 0) {
      const taskAssociations = tasks.map((taskId: string) => ({
        time_block_id: blockResult.id,
        task_id: taskId,
      }));

      const { error: assocError } = await supabase
        .from("time_block_tasks")
        .insert(taskAssociations);

      if (assocError) throw assocError;
    }

    return blockResult;
  }

  async updateTimeBlock(id: string, updates: any) {
    const supabase = this.supabase;
    const { tasks, ...blockUpdates } = updates;

    // Update the time block
    const { data: blockResult, error: blockError } = await supabase
      .from("time_blocks")
      .update(blockUpdates)
      .eq("id", id)
      .select()
      .single();

    if (blockError) throw blockError;

    // Update task associations if provided
    if (tasks !== undefined) {
      // Remove existing associations
      await supabase.from("time_block_tasks").delete().eq("time_block_id", id);

      // Add new associations
      if (tasks.length > 0) {
        const taskAssociations = tasks.map((taskId: string) => ({
          time_block_id: id,
          task_id: taskId,
        }));

        const { error: assocError } = await supabase
          .from("time_block_tasks")
          .insert(taskAssociations);

        if (assocError) throw assocError;
      }
    }

    return blockResult;
  }

  async deleteTimeBlock(id: string) {
    const supabase = this.supabase;
    const { error } = await supabase.from("time_blocks").delete().eq("id", id);

    if (error) throw error;
  }

  async addTaskToTimeBlock(timeBlockId: string, taskId: string) {
    const supabase = this.supabase;
    const { error } = await supabase.from("time_block_tasks").insert({
      time_block_id: timeBlockId,
      task_id: taskId,
    });

    if (error) throw error;
  }

  async removeTaskFromTimeBlock(timeBlockId: string, taskId: string) {
    const supabase = this.supabase;
    const { error } = await supabase
      .from("time_block_tasks")
      .delete()
      .eq("time_block_id", timeBlockId)
      .eq("task_id", taskId);

    if (error) throw error;
  }

  // ---------------------------------------------------------------------------
  // Domino Effect — stakes, edges, task links (Phase 3)
  // RLS scopes every read/write to the authed user's org access; we additionally
  // filter by organization_id / soft-delete to keep results tight.
  // ---------------------------------------------------------------------------

  async getStakes(organizationId: string) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("stakes")
      .select("*")
      .eq("organization_id", organizationId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false });

    if (error) throw error;
    return data || [];
  }

  async getStakeById(id: string) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("stakes")
      .select("*")
      .eq("id", id)
      .is("deleted_at", null)
      .maybeSingle();

    if (error) throw error;
    return data || null;
  }

  async createStake(stake: any) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("stakes")
      .insert(stake)
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async updateStake(id: string, updates: any) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("stakes")
      .update(updates)
      .eq("id", id)
      .is("deleted_at", null)
      .select()
      .maybeSingle();

    if (error) throw error;
    return data || null;
  }

  async softDeleteStake(id: string) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("stakes")
      .update({ deleted_at: new Date().toISOString() })
      .eq("id", id)
      .is("deleted_at", null)
      .select()
      .maybeSingle();

    if (error) throw error;
    return data || null;
  }

  async getStakeEdges(organizationId: string) {
    const supabase = this.supabase;
    // Edge RLS mirrors the parent stake's org; constrain to the org's stakes.
    const { data: stakeRows, error: stakeError } = await supabase
      .from("stakes")
      .select("id")
      .eq("organization_id", organizationId)
      .is("deleted_at", null);

    if (stakeError) throw stakeError;
    const stakeIds = (stakeRows || []).map((row: { id: string }) => row.id);
    if (stakeIds.length === 0) return [];

    const { data, error } = await supabase
      .from("stake_edges")
      .select("*")
      .is("deleted_at", null)
      .in("parent_stake_id", stakeIds);

    if (error) throw error;
    return data || [];
  }

  async createStakeEdge(edge: {
    parent_stake_id: string;
    child_stake_id: string;
    weight_multiplier?: number;
  }) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("stake_edges")
      .insert(edge)
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async deleteStakeEdge(parentStakeId: string, childStakeId: string) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("stake_edges")
      .update({ deleted_at: new Date().toISOString() })
      .eq("parent_stake_id", parentStakeId)
      .eq("child_stake_id", childStakeId)
      .is("deleted_at", null)
      .select()
      .maybeSingle();

    if (error) throw error;
    return data || null;
  }

  async getTaskStakeLinks(taskId: string) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("task_stakes")
      .select("*")
      .eq("task_id", taskId)
      .is("deleted_at", null);

    if (error) throw error;
    return data || [];
  }

  async linkTaskStake(link: {
    task_id: string;
    stake_id: string;
    resolution_type: "defuses_once" | "eliminates";
  }) {
    const supabase = this.supabase;
    // Re-link revives a previously soft-deleted row to respect the (task_id,
    // stake_id) PK; otherwise insert fresh.
    const { data, error } = await supabase
      .from("task_stakes")
      .upsert(
        {
          task_id: link.task_id,
          stake_id: link.stake_id,
          resolution_type: link.resolution_type,
          deleted_at: null,
        },
        { onConflict: "task_id,stake_id" },
      )
      .select()
      .single();

    if (error) throw error;
    return data;
  }

  async unlinkTaskStake(taskId: string, stakeId: string) {
    const supabase = this.supabase;
    const { data, error } = await supabase
      .from("task_stakes")
      .update({ deleted_at: new Date().toISOString() })
      .eq("task_id", taskId)
      .eq("stake_id", stakeId)
      .is("deleted_at", null)
      .select()
      .maybeSingle();

    if (error) throw error;
    return data || null;
  }

  /**
   * Bundle everything computeTaskDominoScores needs for an org: active,
   * non-deleted stakes, their edges, every task↔stake link, and a
   * task_id → time_estimate (minutes) map for effort scaling.
   */
  async getDominoGraphData(organizationId: string) {
    const supabase = this.supabase;

    const stakes = await this.getStakes(organizationId);
    const edges = await this.getStakeEdges(organizationId);

    const stakeIds = (stakes || []).map((s: { id: string }) => s.id);

    let links: any[] = [];
    if (stakeIds.length > 0) {
      const { data: linkRows, error: linkError } = await supabase
        .from("task_stakes")
        .select("*")
        .is("deleted_at", null)
        .in("stake_id", stakeIds);

      if (linkError) throw linkError;
      links = linkRows || [];
    }

    const taskEffortMinutes: Record<string, number> = {};
    const taskIds = Array.from(
      new Set(
        links
          .map((l: { task_id: string }) => l.task_id)
          .filter((id: any) => typeof id === "string" && id),
      ),
    ) as string[];

    if (taskIds.length > 0) {
      const { data: taskRows, error: taskError } = await supabase
        .from("tasks")
        .select("id, time_estimate")
        .in("id", taskIds)
        .is("deleted_at", null);

      if (taskError) throw taskError;
      for (const row of taskRows || []) {
        if (typeof row.time_estimate === "number") {
          taskEffortMinutes[String(row.id)] = row.time_estimate;
        }
      }
    }

    return { stakes, edges, links, taskEffortMinutes };
  }
}
