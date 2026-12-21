import { getAdminClient } from "@/lib/supabase/admin";

export interface RecipientProfile {
  id: string;
  email: string | null;
  first_name?: string | null;
  last_name?: string | null;
  display_name?: string | null;
  status?: string | null;
}

/** Data layer, injectable so the union logic is testable without a database. */
export interface RecipientSource {
  /** user_projects.user_id for the project. */
  projectUserIds(projectId: string): Promise<string[]>;
  /** project_organizations.organization_id (plus the primary owner org). */
  projectOrgIds(projectId: string): Promise<string[]>;
  /** user_organizations.user_id for the orgs. */
  orgUserIds(orgIds: string[]): Promise<string[]>;
  profilesByIds(ids: string[]): Promise<RecipientProfile[]>;
}

/** profiles.status is "active" | "pending" (lib/types.ts). Only active gets mail. */
export const ACTIVE_PROFILE_STATUS = "active";

/**
 * Pure: distinct recipients by lower-cased email, active profiles with an email
 * only. Deterministic order (by email).
 */
export function dedupeActiveRecipients(
  profiles: RecipientProfile[],
): RecipientProfile[] {
  const byEmail = new Map<string, RecipientProfile>();
  for (const p of profiles) {
    const email = p.email?.trim().toLowerCase();
    if (!email || p.status !== ACTIVE_PROFILE_STATUS) continue;
    if (!byEmail.has(email)) byEmail.set(email, { ...p, email });
  }
  return Array.from(byEmail.values()).sort((a, b) =>
    (a.email as string).localeCompare(b.email as string),
  );
}

/**
 * Union of (user_projects -> profiles) and
 * (project_organizations -> user_organizations -> profiles), distinct by email,
 * active profiles only.
 */
export async function getProjectNotificationRecipients(
  projectId: string,
  source: RecipientSource = defaultRecipientSource(),
): Promise<RecipientProfile[]> {
  const [directIds, orgIds] = await Promise.all([
    source.projectUserIds(projectId),
    source.projectOrgIds(projectId),
  ]);
  const orgMemberIds = orgIds.length ? await source.orgUserIds(orgIds) : [];
  const ids = Array.from(new Set([...directIds, ...orgMemberIds].filter(Boolean)));
  if (!ids.length) return [];
  return dedupeActiveRecipients(await source.profilesByIds(ids));
}

const CHUNK = 100;

export function defaultRecipientSource(): RecipientSource {
  const admin = () => getAdminClient();
  const chunks = <T,>(xs: T[]) => {
    const out: T[][] = [];
    for (let i = 0; i < xs.length; i += CHUNK) out.push(xs.slice(i, i + CHUNK));
    return out;
  };
  return {
    async projectUserIds(projectId) {
      const { data, error } = await admin()
        .from("user_projects")
        .select("user_id")
        .eq("project_id", projectId);
      if (error) throw error;
      return (data || []).map((r: { user_id: string }) => r.user_id);
    },
    async projectOrgIds(projectId) {
      const ids = new Set<string>();
      const { data: proj, error: pErr } = await admin()
        .from("projects")
        .select("organization_id")
        .eq("id", projectId)
        .maybeSingle();
      if (pErr) throw pErr;
      if (proj?.organization_id) ids.add(proj.organization_id);
      const { data, error } = await admin()
        .from("project_organizations")
        .select("organization_id")
        .eq("project_id", projectId);
      // Table may not exist before its migration: fall back to the primary owner.
      if (error && !/project_organizations/.test(`${error.message}`)) throw error;
      for (const r of data || []) ids.add((r as { organization_id: string }).organization_id);
      return Array.from(ids);
    },
    async orgUserIds(orgIds) {
      const { data, error } = await admin()
        .from("user_organizations")
        .select("user_id")
        .in("organization_id", orgIds);
      if (error) throw error;
      return (data || []).map((r: { user_id: string }) => r.user_id);
    },
    async profilesByIds(ids) {
      const out: RecipientProfile[] = [];
      for (const c of chunks(ids)) {
        const { data, error } = await admin()
          .from("profiles")
          .select("id,email,first_name,last_name,display_name,status")
          .in("id", c);
        if (error) throw error;
        out.push(...((data || []) as RecipientProfile[]));
      }
      return out;
    },
  };
}
