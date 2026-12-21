import { getAdminClient } from "@/lib/supabase/admin";
import type { NotificationScope, ScopeType } from "./scopes";

export interface SuppressionRow {
  email: string;
  scope_type: string;
  scope_id: string;
}

/** Store, injectable for tests. */
export interface PreferenceStore {
  /** Suppression rows for these emails (lower-cased). */
  suppressionsFor(emails: string[]): Promise<SuppressionRow[]>;
  suppress(input: {
    email: string;
    scopeType: ScopeType;
    scopeId: string;
    profileId?: string | null;
  }): Promise<void>;
}

export const suppressionKey = (email: string, t: string, id: string) =>
  `${email.trim().toLowerCase()}|${t}|${id}`;

/**
 * Pure: split recipients into those to email and those skipped, where a
 * recipient is skipped when ANY of the notification's scopes is suppressed for
 * their email.
 */
export function partitionBySuppression<R extends { email: string | null }>(
  recipients: R[],
  scopes: Pick<NotificationScope, "scopeType" | "scopeId">[],
  rows: SuppressionRow[],
): { send: R[]; skipped: R[] } {
  const set = new Set(rows.map((r) => suppressionKey(r.email, r.scope_type, r.scope_id)));
  const send: R[] = [];
  const skipped: R[] = [];
  for (const r of recipients) {
    const email = r.email || "";
    const blocked = scopes.some((s) => set.has(suppressionKey(email, s.scopeType, s.scopeId)));
    (blocked ? skipped : send).push(r);
  }
  return { send, skipped };
}

/** Load preferences and filter. A lookup error throws, so the caller sends nothing rather than mailing someone who may have opted out. */
export async function filterSuppressedRecipients<R extends { email: string | null }>(
  recipients: R[],
  scopes: Pick<NotificationScope, "scopeType" | "scopeId">[],
  store: PreferenceStore = defaultPreferenceStore(),
) {
  const emails = recipients.map((r) => (r.email || "").toLowerCase()).filter(Boolean);
  if (!emails.length) return { send: [] as R[], skipped: [] as R[] };
  return partitionBySuppression(recipients, scopes, await store.suppressionsFor(emails));
}

export function defaultPreferenceStore(): PreferenceStore {
  return {
    async suppressionsFor(emails) {
      const { data, error } = await getAdminClient()
        .from("notification_preferences")
        .select("email,scope_type,scope_id")
        .in("email", emails);
      if (error) throw error;
      return (data || []) as SuppressionRow[];
    },
    async suppress({ email, scopeType, scopeId, profileId }) {
      const { error } = await getAdminClient()
        .from("notification_preferences")
        .upsert(
          {
            email: email.trim().toLowerCase(),
            profile_id: profileId ?? null,
            scope_type: scopeType,
            scope_id: scopeId,
          },
          { onConflict: "email,scope_type,scope_id", ignoreDuplicates: true },
        );
      if (error) throw error;
    },
  };
}
