// Journal data access. One place for the API routes and the MCP tools.
//
// Uses the service client (same as the rest of the mobile API), so EVERY query
// here is explicitly scoped by `user_id` — the caller's id comes from a
// verified token or session, never from the request body. The table's own RLS
// policy (user_id = auth.uid()) is the second wall.
import { createServiceSupabase } from "@/lib/mobile/api";
import {
  isJournalCategory,
  type JournalEntry,
  type JournalEntryInput,
} from "./types";

const TABLE = "journal_entries";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class JournalValidationError extends Error {}

export const isUuid = (value: unknown): value is string =>
  typeof value === "string" && UUID_RE.test(value);

const toEntry = (row: any): JournalEntry => ({
  id: row.id,
  category: row.category,
  thread: row.thread ?? "",
  title: row.title,
  body: row.body ?? "",
  entryDate: row.entry_date,
  targetDate: row.target_date ?? null,
  resolvedAt: row.resolved_at ?? null,
  convergesTo: row.converges_to ?? null,
  order: row.order_index ?? 0,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const optionalDate = (value: unknown, field: string): string | null => {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !DATE_RE.test(value)) {
    throw new JournalValidationError(`${field} must be a YYYY-MM-DD date`);
  }
  return value;
};

/**
 * Turns request input into column values. Only the fields present in `input`
 * are returned, so the same function serves create and partial update.
 */
async function toColumns(
  userId: string,
  input: JournalEntryInput,
  selfId?: string,
): Promise<Record<string, unknown>> {
  const columns: Record<string, unknown> = {};

  if (input.title !== undefined) {
    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (!title) throw new JournalValidationError("title is required");
    if (title.length > 300) {
      throw new JournalValidationError("title must be 300 characters or fewer");
    }
    columns.title = title;
  }

  if (input.body !== undefined) {
    if (typeof input.body !== "string") {
      throw new JournalValidationError("body must be text");
    }
    if (input.body.length > 20000) {
      throw new JournalValidationError("body must be 20,000 characters or fewer");
    }
    columns.body = input.body;
  }

  if (input.category !== undefined) {
    if (!isJournalCategory(input.category)) {
      throw new JournalValidationError(
        "category must be one of enjoy, dont_enjoy, dont_mind, need_more, reflection",
      );
    }
    columns.category = input.category;
  }

  if (input.thread !== undefined) {
    const thread = typeof input.thread === "string" ? input.thread.trim() : "";
    if (thread.length > 80) {
      throw new JournalValidationError("thread must be 80 characters or fewer");
    }
    columns.thread = thread;
  }

  if (input.entryDate !== undefined) {
    const date = optionalDate(input.entryDate, "entryDate");
    if (!date) throw new JournalValidationError("entryDate cannot be empty");
    columns.entry_date = date;
  }

  if (input.targetDate !== undefined) {
    columns.target_date = optionalDate(input.targetDate, "targetDate");
  }

  if (input.resolved !== undefined) {
    columns.resolved_at = input.resolved ? new Date().toISOString() : null;
  }

  if (input.order !== undefined) {
    const order = Number(input.order);
    if (!Number.isInteger(order)) {
      throw new JournalValidationError("order must be a whole number");
    }
    columns.order_index = order;
  }

  if (input.convergesTo !== undefined) {
    if (input.convergesTo === null || input.convergesTo === "") {
      columns.converges_to = null;
    } else {
      if (!isUuid(input.convergesTo)) {
        throw new JournalValidationError("convergesTo must be an entry id");
      }
      if (input.convergesTo === selfId) {
        throw new JournalValidationError("An entry cannot converge into itself");
      }
      // The target must be one of the caller's own live entries.
      const { data } = await createServiceSupabase()
        .from(TABLE)
        .select("id")
        .eq("id", input.convergesTo)
        .eq("user_id", userId)
        .is("deleted_at", null)
        .maybeSingle();
      if (!data) {
        throw new JournalValidationError("convergesTo entry was not found");
      }
      columns.converges_to = input.convergesTo;
    }
  }

  return columns;
}

export async function listJournalEntries(userId: string): Promise<JournalEntry[]> {
  const { data, error } = await createServiceSupabase()
    .from(TABLE)
    .select("*")
    .eq("user_id", userId)
    .is("deleted_at", null)
    .order("entry_date", { ascending: true })
    .order("order_index", { ascending: true })
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []).map(toEntry);
}

export async function createJournalEntry(
  userId: string,
  input: JournalEntryInput,
): Promise<JournalEntry> {
  const columns = await toColumns(userId, input);
  if (!columns.title) throw new JournalValidationError("title is required");

  if (columns.order_index === undefined) {
    // Append after the caller's existing entries.
    const { data: last } = await createServiceSupabase()
      .from(TABLE)
      .select("order_index")
      .eq("user_id", userId)
      .is("deleted_at", null)
      .order("order_index", { ascending: false })
      .limit(1)
      .maybeSingle();
    columns.order_index = (last?.order_index ?? -1) + 1;
  }

  const { data, error } = await createServiceSupabase()
    .from(TABLE)
    .insert({ ...columns, user_id: userId })
    .select("*")
    .single();
  if (error || !data) throw new Error(error?.message || "Failed to create entry");
  return toEntry(data);
}

/** Returns null when the entry does not exist for this user. */
export async function updateJournalEntry(
  userId: string,
  id: string,
  input: JournalEntryInput,
): Promise<JournalEntry | null> {
  if (!isUuid(id)) return null;
  const columns = await toColumns(userId, input, id);
  if (Object.keys(columns).length === 0) {
    throw new JournalValidationError("Nothing to update");
  }

  const { data, error } = await createServiceSupabase()
    .from(TABLE)
    .update(columns)
    .eq("id", id)
    .eq("user_id", userId)
    .is("deleted_at", null)
    .select("*")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? toEntry(data) : null;
}

/** Soft delete. Returns false when the entry does not exist for this user. */
export async function deleteJournalEntry(
  userId: string,
  id: string,
): Promise<boolean> {
  if (!isUuid(id)) return false;
  const supabase = createServiceSupabase();
  const { data, error } = await supabase
    .from(TABLE)
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", userId)
    .is("deleted_at", null)
    .select("id")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return false;

  // Nothing should keep converging into a deleted entry.
  await supabase
    .from(TABLE)
    .update({ converges_to: null })
    .eq("user_id", userId)
    .eq("converges_to", id);
  return true;
}
