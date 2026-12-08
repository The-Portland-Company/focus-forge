// MCP tool definitions for the Journal — a private, per-user log of what the
// caller enjoys, doesn't enjoy, doesn't mind and needs more of, plus dated
// reflections. Every call is scoped to ctx.userId inside lib/journal/service.
import type { McpTool, McpToolResult } from "@/lib/mcp/server/types";
import {
  JournalValidationError,
  createJournalEntry,
  deleteJournalEntry,
  listJournalEntries,
  updateJournalEntry,
} from "@/lib/journal/service";
import { JOURNAL_CATEGORIES } from "@/lib/journal/types";

const toResult = (value: unknown): McpToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value ?? null) }],
  structuredContent: Array.isArray(value) ? { items: value } : value,
});

const errorResult = (message: string): McpToolResult => ({
  content: [{ type: "text", text: JSON.stringify({ error: message }) }],
  isError: true,
});

const fail = (error: unknown, fallback: string): McpToolResult =>
  errorResult(error instanceof JournalValidationError ? error.message : fallback);

const ENTRY_FIELDS = {
  category: {
    type: "string",
    enum: [...JOURNAL_CATEGORIES],
    description:
      "enjoy, dont_enjoy, dont_mind, need_more, or reflection (a dated free-form note).",
  },
  thread: {
    type: "string",
    description:
      "Theme the entry belongs to, e.g. Family or Sales. Each thread is one branch of the Multiverse timeline.",
  },
  title: { type: "string", description: "The entry in one line." },
  body: { type: "string", description: "Optional detail." },
  entryDate: { type: "string", description: "YYYY-MM-DD. Defaults to today." },
  targetDate: {
    type: ["string", "null"],
    description: "YYYY-MM-DD an open need is hoped to land, or null.",
  },
  resolved: {
    type: "boolean",
    description: "True once a need has been met; false to reopen it.",
  },
  convergesTo: {
    type: ["string", "null"],
    description: "Id of the entry this one feeds into, or null.",
  },
} as const;

export const JOURNAL_MCP_TOOLS: McpTool[] = [
  {
    name: "list_journal_entries",
    title: "List journal entries",
    description:
      "List the caller's journal entries: what they enjoy, don't enjoy, don't mind, need more of, and their reflections.",
    inputSchema: {
      type: "object",
      properties: {
        category: {
          type: "string",
          enum: [...JOURNAL_CATEGORIES],
          description: "Only entries in this category.",
        },
      },
      additionalProperties: false,
    },
    requiredScopes: ["read"],
    handler: async (args, ctx) => {
      try {
        const entries = await listJournalEntries(ctx.userId);
        const category = args?.category;
        return toResult({
          entries: category
            ? entries.filter((e) => e.category === category)
            : entries,
        });
      } catch (error) {
        return fail(error, "Failed to list journal entries");
      }
    },
  },
  {
    name: "create_journal_entry",
    title: "Create journal entry",
    description: "Add an entry to the caller's journal.",
    inputSchema: {
      type: "object",
      properties: ENTRY_FIELDS,
      required: ["title"],
      additionalProperties: false,
    },
    requiredScopes: ["write"],
    handler: async (args, ctx) => {
      try {
        return toResult(await createJournalEntry(ctx.userId, args ?? {}));
      } catch (error) {
        return fail(error, "Failed to create journal entry");
      }
    },
  },
  {
    name: "update_journal_entry",
    title: "Update journal entry",
    description:
      "Change a journal entry. Send only the fields that change; resolved: true marks a need as met.",
    inputSchema: {
      type: "object",
      properties: {
        entryId: { type: "string", description: "The entry id." },
        ...ENTRY_FIELDS,
      },
      required: ["entryId"],
      additionalProperties: false,
    },
    requiredScopes: ["write"],
    handler: async (args, ctx) => {
      const { entryId, ...changes } = args ?? {};
      if (!entryId) return errorResult("entryId is required");
      try {
        const entry = await updateJournalEntry(ctx.userId, String(entryId), changes);
        return entry ? toResult(entry) : errorResult("entry_not_found");
      } catch (error) {
        return fail(error, "Failed to update journal entry");
      }
    },
  },
  {
    name: "delete_journal_entry",
    title: "Delete journal entry",
    description: "Delete a journal entry.",
    inputSchema: {
      type: "object",
      properties: {
        entryId: { type: "string", description: "The entry id." },
      },
      required: ["entryId"],
      additionalProperties: false,
    },
    requiredScopes: ["write"],
    handler: async (args, ctx) => {
      const entryId = String(args?.entryId ?? "");
      if (!entryId) return errorResult("entryId is required");
      try {
        const deleted = await deleteJournalEntry(ctx.userId, entryId);
        return deleted ? toResult({ id: entryId }) : errorResult("entry_not_found");
      } catch (error) {
        return fail(error, "Failed to delete journal entry");
      }
    },
  },
];
