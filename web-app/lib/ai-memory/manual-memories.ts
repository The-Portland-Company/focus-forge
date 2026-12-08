// Server-side CRUD for the user's AI memories (shown as "AI Memory" on the AI
// Rules page and exposed to MCP as AI training rules). Shared by the
// /api/ai-memory/memories routes and lib/mcp/tools/rules.ts so both use one
// code path.
//
// Memories are owned by one user. Writes use the service-role client, so the
// explicit user_id filter on every query is the access check (same as the
// routes always did). Delete is a soft delete: status = 'deleted'.
import { getAdminClient } from "@/lib/supabase/admin";
import { recordAIMemoryEvent } from "@/lib/ai-memory/write";
import { generateEmbedding } from "@/lib/ai-core/embeddings";

/** Every column except the 1536-dim embedding, for callers that don't need it. */
export const AI_MEMORY_COLUMNS_NO_EMBEDDING =
  "id,user_id,organization_id,memory_type,input_text,normalized_summary,outcome_json,source_event_id,source_type,weight,confidence,source_count,status,last_used_at,created_at,updated_at";

export class AIMemoryNotFoundError extends Error {
  constructor() {
    super("Not found");
  }
}

export type ManualMemoryCreate = {
  memoryType: string;
  inputText: string;
  outcome?: unknown;
  normalizedSummary?: string | null;
};

export type ManualMemoryUpdate = {
  memoryType?: string;
  inputText?: string;
  outcome?: unknown;
  normalizedSummary?: string;
  status?: string;
};

export async function listMemoriesForUser(
  userId: string,
  options: { columns?: string; status?: "active" | "archived" } = {},
) {
  const admin = getAdminClient();
  let query = admin
    .from("ai_memories")
    .select(options.columns ?? "*")
    .eq("user_id", userId);
  query = options.status
    ? query.eq("status", options.status)
    : query.neq("status", "deleted");
  const { data, error } = await query.order("updated_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as Record<string, any>[];
}

export async function getMemoryForUser(
  userId: string,
  memoryId: string,
  columns: string = "*",
) {
  const admin = getAdminClient();
  const { data, error } = await admin
    .from("ai_memories")
    .select(columns)
    .eq("id", memoryId)
    .eq("user_id", userId)
    .neq("status", "deleted")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new AIMemoryNotFoundError();
  return data as unknown as Record<string, any>;
}

export async function createManualMemory(
  userId: string,
  input: ManualMemoryCreate,
) {
  const admin = getAdminClient();
  const { memoryType, inputText, outcome, normalizedSummary } = input;

  // Record the originating event (best-effort).
  let sourceEventId: string | null = null;
  try {
    const evt = await recordAIMemoryEvent(admin, {
      user_id: userId,
      source_type: "manual",
      event_type: "memory_created",
      after_json: { input_text: inputText, outcome: outcome ?? null },
      reason: "manual",
    });
    sourceEventId = evt.id;
  } catch (e) {
    console.error("manual memory event record failed:", e);
  }

  const embedding = await generateEmbedding(inputText);

  const { data, error } = await admin
    .from("ai_memories")
    .insert({
      user_id: userId,
      organization_id: null,
      memory_type: memoryType,
      input_text: inputText,
      normalized_summary: normalizedSummary || inputText,
      outcome_json: outcome ?? {},
      source_event_id: sourceEventId,
      source_type: "manual_memory",
      weight: 2,
      confidence: 0.7,
      source_count: 1,
      embedding,
      status: "active",
    })
    .select()
    .single();

  if (error) throw new Error(error.message);
  return data as Record<string, any>;
}

export async function updateMemoryForUser(
  userId: string,
  memoryId: string,
  input: ManualMemoryUpdate,
) {
  const admin = getAdminClient();
  const { data: existing, error: fetchError } = await admin
    .from("ai_memories")
    .select("*")
    .eq("id", memoryId)
    .eq("user_id", userId)
    .maybeSingle();

  if (fetchError) throw new Error(fetchError.message);
  if (!existing) throw new AIMemoryNotFoundError();

  const { memoryType, inputText, outcome, normalizedSummary, status } = input;

  const update: Record<string, unknown> = {};
  if (memoryType !== undefined) update.memory_type = memoryType;
  if (normalizedSummary !== undefined) update.normalized_summary = normalizedSummary;
  if (outcome !== undefined) update.outcome_json = outcome;
  if (status !== undefined) update.status = status;

  const inputChanged = inputText !== undefined && inputText !== existing.input_text;
  if (inputText !== undefined) update.input_text = inputText;
  if (inputChanged) {
    update.embedding = await generateEmbedding(inputText as string);
  }

  const { data, error } = await admin
    .from("ai_memories")
    .update(update)
    .eq("id", memoryId)
    .eq("user_id", userId)
    .select()
    .single();

  if (error) throw new Error(error.message);

  // Record event (best-effort).
  try {
    const eventType = status === "archived" ? "memory_archived" : "memory_edited";
    await recordAIMemoryEvent(admin, {
      user_id: userId,
      source_type: "manual",
      source_id: memoryId,
      event_type: eventType,
      before_json: {
        input_text: existing.input_text,
        status: existing.status,
      },
      after_json: { input_text: data.input_text, status: data.status },
      reason: "manual",
    });
  } catch (e) {
    console.error("memory edit event record failed:", e);
  }

  return data as Record<string, any>;
}

/**
 * Soft-delete (status = 'deleted'). Matches nothing (and records nothing) when
 * the memory isn't the user's; callers that need a not-found signal pass
 * `requireExisting`.
 */
export async function softDeleteMemoryForUser(
  userId: string,
  memoryId: string,
  options: { requireExisting?: boolean } = {},
) {
  const admin = getAdminClient();

  if (options.requireExisting) {
    await getMemoryForUser(userId, memoryId, "id");
  }

  const { error } = await admin
    .from("ai_memories")
    .update({ status: "deleted" })
    .eq("id", memoryId)
    .eq("user_id", userId);

  if (error) throw new Error(error.message);

  try {
    await recordAIMemoryEvent(admin, {
      user_id: userId,
      source_type: "manual",
      source_id: memoryId,
      event_type: "memory_deleted",
      reason: "manual",
    });
  } catch (e) {
    console.error("memory delete event record failed:", e);
  }

  return { id: memoryId, deleted: true };
}
