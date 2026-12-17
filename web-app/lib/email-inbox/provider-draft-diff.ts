/**
 * Decides whether a provider-synced Drafts row actually changed, so the Drafts
 * mirror can skip the UPDATE for rows that are identical to what the provider
 * reports. The mirror runs on every mailbox sync; blindly rewriting every draft
 * each time (and bumping updated_at) made `email_outbound_drafts` UPDATEs one of
 * the hottest statements in the database.
 */

/** Columns compared; also the columns the mirror must SELECT for the check. */
export const PROVIDER_DRAFT_COMPARED_COLUMNS = [
  "status",
  "subject",
  "content_text",
  "content_html",
  "to_json",
  "cc_json",
  "bcc_json",
  "internet_message_id",
  "provider_folder_path",
] as const;

type ComparedColumn = (typeof PROVIDER_DRAFT_COMPARED_COLUMNS)[number];

/** Structural equality that ignores object key order (jsonb reorders keys). */
export function jsonValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((value, index) => jsonValuesEqual(value, b[index]));
  }
  if (typeof a === "object") {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const leftKeys = Object.keys(left);
    if (leftKeys.length !== Object.keys(right).length) return false;
    return leftKeys.every(
      (key) => key in right && jsonValuesEqual(left[key], right[key]),
    );
  }
  return false;
}

/**
 * True when any compared column differs. Any missing or unexpected value is
 * treated as "changed", so the worst case is the old behavior (one UPDATE).
 */
export function providerDraftChanged(
  existing: Partial<Record<ComparedColumn, unknown>> | null | undefined,
  next: Record<ComparedColumn, unknown>,
): boolean {
  if (!existing) return true;
  return PROVIDER_DRAFT_COMPARED_COLUMNS.some(
    (column) => !jsonValuesEqual(existing[column], next[column]),
  );
}
