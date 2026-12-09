// MCP tools for the AI Rules page: Deterministic Rules and AI Training Rules.
//
// - Deterministic rules are the email "Code Rules" (table email_rules). They
//   run as code on every inbound message before any AI sees it. These tools
//   wrap the same lib/email-inbox/server functions the /api/email/rules routes
//   use; writes first pass ensureRuleManage, which mirrors the table's manage
//   RLS policy. The app has no soft delete for these: deletion is permanent,
//   and setting isActive=false is the reversible way to turn one off.
// - AI training rules are the user's AI memories (table ai_memories, the "AI
//   Memory" tab): natural-language precedents injected into AI prompts for
//   email classification, project routing, priority and estimates. They are
//   owned by one user. Delete is a soft delete (status 'deleted').
//
// Reads need the read scope (forge:read); writes need write (forge:write).
import {
  createRule,
  deleteRule,
  ensureRuleManage,
  getRuleForUser,
  listRulesForUser,
  updateRule,
} from "@/lib/email-inbox/server";
import {
  AI_MEMORY_COLUMNS_NO_EMBEDDING,
  createManualMemory,
  getMemoryForUser,
  listMemoriesForUser,
  softDeleteMemoryForUser,
  updateMemoryForUser,
} from "@/lib/ai-memory/manual-memories";
import { MEMORY_TYPES } from "@/lib/ai-memory/types";
import type { EmailRule } from "@/lib/types";
import type { McpTool, McpToolResult } from "@/lib/mcp/server/types";
import {
  AI_TRAINING_RULE_LIST_STATUSES,
  AI_TRAINING_RULE_SETTABLE_STATUSES,
  RULE_ACTION_TYPES,
  RULE_CLASSIFICATION_VALUES,
  RULE_CONDITION_FIELDS,
  RULE_CONDITION_OPERATORS,
  RULE_MATCH_MODES,
  RULE_SOURCES,
  parseAiTrainingRuleCreate,
  parseAiTrainingRuleUpdate,
  parseDeterministicRuleCreate,
  parseDeterministicRuleUpdate,
  requireId,
  RuleInputError,
} from "@/lib/mcp/tools/rules-validation";

// Same result shape as lib/mcp/tools/email.ts: structuredContent must be an
// object, so arrays are wrapped as { items }.
const toResult = (value: unknown): McpToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value ?? null) }],
  structuredContent: Array.isArray(value) ? { items: value } : value,
});

const optionalString = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

/** Public shape of an AI training rule (never the embedding vector). */
export const toAiTrainingRule = (row: Record<string, any>) => ({
  id: row.id,
  memoryType: row.memory_type,
  inputText: row.input_text,
  normalizedSummary: row.normalized_summary,
  outcome: row.outcome_json ?? {},
  status: row.status,
  sourceType: row.source_type,
  weight: row.weight === null || row.weight === undefined ? null : Number(row.weight),
  confidence:
    row.confidence === null || row.confidence === undefined ? null : Number(row.confidence),
  sourceCount: row.source_count ?? null,
  organizationId: row.organization_id ?? null,
  lastUsedAt: row.last_used_at ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** Deterministic rules as returned by the tools (drops the internal fingerprint). */
const toDeterministicRule = ({ fingerprint: _fingerprint, ...rule }: EmailRule) => rule;

const CONDITIONS_SCHEMA = {
  type: "array",
  minItems: 1,
  description:
    "What a message must match. With matchMode 'all' every condition must match; with 'any' one is enough. An empty list is not allowed (it would match all mail).",
  items: {
    type: "object",
    properties: {
      field: { type: "string", enum: [...RULE_CONDITION_FIELDS] },
      operator: {
        type: "string",
        enum: [...RULE_CONDITION_OPERATORS],
        description:
          "'matches' treats value as a pattern ({} and * wildcards). Matching is case-insensitive.",
      },
      value: { type: "string" },
    },
    required: ["field", "operator", "value"],
    additionalProperties: false,
  },
};

const ACTIONS_SCHEMA = {
  type: "array",
  minItems: 1,
  description: `What to do with a matching message. set_classification needs value (one of: ${RULE_CLASSIFICATION_VALUES.join(", ")}); set_inbox_tab needs an inbox tab id as value; skip_ai means the AI never runs on the message.`,
  items: {
    type: "object",
    properties: {
      type: { type: "string", enum: [...RULE_ACTION_TYPES] },
      value: { type: ["string", "number", "boolean", "null"] },
    },
    required: ["type"],
    additionalProperties: false,
  },
};

const RULE_ID_SCHEMA = { type: "string", description: "The rule id." };

const DETERMINISTIC_EDIT_PROPERTIES = {
  name: { type: "string", description: "Short rule name." },
  description: { type: ["string", "null"] },
  priority: {
    type: "integer",
    minimum: 0,
    description: "Lower runs first. Default 100.",
  },
  matchMode: { type: "string", enum: [...RULE_MATCH_MODES] },
  stopProcessing: {
    type: "boolean",
    description: "Stop evaluating later rules once this one matches.",
  },
  isActive: { type: "boolean" },
  conditions: CONDITIONS_SCHEMA,
  actions: ACTIONS_SCHEMA,
  groupKey: {
    type: ["string", "null"],
    description: "Optional grouping, e.g. receipts, otp, newsletters, known_contacts, vendors.",
  },
};

const MEMORY_TYPE_SCHEMA = {
  type: "string",
  enum: [...MEMORY_TYPES],
  description:
    "Which AI judgment this rule guides. email_categorization and project_routing shape inbox triage.",
};

const AI_TRAINING_EDIT_PROPERTIES = {
  memoryType: MEMORY_TYPE_SCHEMA,
  inputText: {
    type: "string",
    description:
      "The situation this rule applies to, in plain language (used to find it for similar cases).",
  },
  normalizedSummary: {
    type: "string",
    description:
      "The rule as the AI should read it, e.g. 'Invoices from Acme go to the Billing project'. Defaults to inputText.",
  },
  outcome: {
    type: ["object", "string"],
    description:
      "The expected outcome, as a JSON object (e.g. {\"project\": \"Billing\"}) or a short note.",
  },
};

// Errors from validation carry a precise message; pass them through as-is.
const run = async (fn: () => Promise<McpToolResult>): Promise<McpToolResult> => {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof RuleInputError) {
      return {
        content: [{ type: "text", text: error.message }],
        isError: true,
        structuredContent: { error: "invalid_input", message: error.message },
      };
    }
    throw error;
  }
};

export const RULES_MCP_TOOLS: McpTool[] = [
  // ─── Deterministic rules (email Code Rules) ────────────────────────────────
  {
    name: "list_deterministic_rules",
    title: "List deterministic rules",
    description:
      "List the email deterministic rules (Code Rules) the user can see: their own, their mailboxes' and their organizations'. These run as code on every inbound message before any AI, in priority order (lower first). Thread matchedRuleIds and winningRuleId refer to these ids.",
    inputSchema: {
      type: "object",
      properties: {
        mailboxId: {
          type: "string",
          description: "Only rules scoped to this mailbox.",
        },
        isActive: { type: "boolean", description: "Only active (true) or inactive (false) rules." },
        source: { type: "string", enum: [...RULE_SOURCES] },
      },
      additionalProperties: false,
    },
    requiredScopes: ["read"],
    handler: async (args, ctx) => {
      const mailboxId = optionalString(args?.mailboxId);
      const source = optionalString(args?.source);
      const isActive = typeof args?.isActive === "boolean" ? args.isActive : undefined;
      const rules = (await listRulesForUser(ctx.userId)).filter(
        (rule) =>
          (mailboxId === undefined || rule.mailboxId === mailboxId) &&
          (source === undefined || rule.source === source) &&
          (isActive === undefined || rule.isActive === isActive),
      );
      return toResult(rules.map(toDeterministicRule));
    },
  },
  {
    name: "get_deterministic_rule",
    title: "Get a deterministic rule",
    description:
      "Get one email deterministic rule (Code Rule) by id, with its conditions, actions, priority and hit count.",
    inputSchema: {
      type: "object",
      properties: { ruleId: RULE_ID_SCHEMA },
      required: ["ruleId"],
      additionalProperties: false,
    },
    requiredScopes: ["read"],
    handler: (args, ctx) =>
      run(async () =>
        toResult(
          toDeterministicRule(
            await getRuleForUser(ctx.userId, requireId(args?.ruleId, "ruleId")),
          ),
        ),
      ),
  },
  {
    name: "create_deterministic_rule",
    title: "Create a deterministic rule",
    description:
      "Create an email deterministic rule (Code Rule) owned by the user, optionally scoped to one mailbox they manage. It applies to new mail from then on. Fails if an identical active rule already exists.",
    inputSchema: {
      type: "object",
      properties: {
        ...DETERMINISTIC_EDIT_PROPERTIES,
        mailboxId: {
          type: ["string", "null"],
          description: "Scope to one mailbox the user manages. Omit for all of the user's mail.",
        },
      },
      required: ["name", "conditions", "actions"],
      additionalProperties: false,
    },
    requiredScopes: ["write"],
    handler: (args, ctx) =>
      run(async () => {
        const input = parseDeterministicRuleCreate(args ?? {});
        // Scope is always the caller (and optionally a mailbox createRule
        // checks they manage); userId/organizationId are never taken from args.
        const rule = await createRule(ctx.userId, { ...input, source: "user" });
        return toResult(toDeterministicRule(rule));
      }),
  },
  {
    name: "update_deterministic_rule",
    title: "Update a deterministic rule",
    description:
      "Change an email deterministic rule (Code Rule). Only the fields given change; conditions and actions are replaced whole when given. Set isActive=false to turn a rule off without deleting it. Scope (mailbox, owner) can't be changed.",
    inputSchema: {
      type: "object",
      properties: { ruleId: RULE_ID_SCHEMA, ...DETERMINISTIC_EDIT_PROPERTIES },
      required: ["ruleId"],
      additionalProperties: false,
    },
    requiredScopes: ["write"],
    handler: (args, ctx) =>
      run(async () => {
        const ruleId = requireId(args?.ruleId, "ruleId");
        const { ruleId: _ruleId, ...fields } = args ?? {};
        const input = parseDeterministicRuleUpdate(fields);
        await ensureRuleManage(ctx.userId, ruleId);
        const rule = await updateRule(ctx.userId, ruleId, input);
        return toResult(toDeterministicRule(rule));
      }),
  },
  {
    name: "delete_deterministic_rule",
    title: "Delete a deterministic rule",
    description:
      "Permanently delete an email deterministic rule (Code Rule) and its run history. This can't be undone; prefer update_deterministic_rule with isActive=false to turn it off.",
    inputSchema: {
      type: "object",
      properties: { ruleId: RULE_ID_SCHEMA },
      required: ["ruleId"],
      additionalProperties: false,
    },
    requiredScopes: ["write"],
    handler: (args, ctx) =>
      run(async () => {
        const ruleId = requireId(args?.ruleId, "ruleId");
        await ensureRuleManage(ctx.userId, ruleId);
        return toResult(await deleteRule(ctx.userId, ruleId));
      }),
  },

  // ─── AI training rules (AI Memory) ─────────────────────────────────────────
  {
    name: "list_ai_training_rules",
    title: "List AI training rules",
    description:
      "List the user's AI training rules (the AI Memory tab): plain-language precedents the AI reads when it classifies email, routes to projects, and judges priority, urgency and estimates. Unlike deterministic rules they guide the AI rather than run as code. Newest first.",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: [...AI_TRAINING_RULE_LIST_STATUSES],
          description: "active (default), archived, or all (active and archived).",
        },
        memoryType: MEMORY_TYPE_SCHEMA,
      },
      additionalProperties: false,
    },
    requiredScopes: ["read"],
    handler: (args, ctx) =>
      run(async () => {
        const statusArg = args?.status ?? "active";
        if (!(AI_TRAINING_RULE_LIST_STATUSES as readonly unknown[]).includes(statusArg)) {
          throw new RuleInputError(
            `status must be one of: ${AI_TRAINING_RULE_LIST_STATUSES.join(", ")}`,
          );
        }
        const memoryType = optionalString(args?.memoryType);
        const rows = await listMemoriesForUser(ctx.userId, {
          columns: AI_MEMORY_COLUMNS_NO_EMBEDDING,
          status: statusArg === "all" ? undefined : (statusArg as "active" | "archived"),
        });
        return toResult(
          rows
            .filter((row) => memoryType === undefined || row.memory_type === memoryType)
            .map(toAiTrainingRule),
        );
      }),
  },
  {
    name: "get_ai_training_rule",
    title: "Get an AI training rule",
    description: "Get one of the user's AI training rules (AI Memory) by id.",
    inputSchema: {
      type: "object",
      properties: { ruleId: RULE_ID_SCHEMA },
      required: ["ruleId"],
      additionalProperties: false,
    },
    requiredScopes: ["read"],
    handler: (args, ctx) =>
      run(async () =>
        toResult(
          toAiTrainingRule(
            await getMemoryForUser(
              ctx.userId,
              requireId(args?.ruleId, "ruleId"),
              AI_MEMORY_COLUMNS_NO_EMBEDDING,
            ),
          ),
        ),
      ),
  },
  {
    name: "create_ai_training_rule",
    title: "Create an AI training rule",
    description:
      "Add an AI training rule (AI Memory) for the user: a plain-language precedent the AI will apply to similar cases. Created active, with the same weight as one added in the app.",
    inputSchema: {
      type: "object",
      properties: AI_TRAINING_EDIT_PROPERTIES,
      required: ["memoryType", "inputText"],
      additionalProperties: false,
    },
    requiredScopes: ["write"],
    handler: (args, ctx) =>
      run(async () => {
        const input = parseAiTrainingRuleCreate(args ?? {});
        const row = await createManualMemory(ctx.userId, input);
        return toResult(toAiTrainingRule(row));
      }),
  },
  {
    name: "update_ai_training_rule",
    title: "Update an AI training rule",
    description:
      "Change one of the user's AI training rules (AI Memory). Only the fields given change. Set status to archived to stop the AI using it without deleting it, or active to restore it.",
    inputSchema: {
      type: "object",
      properties: {
        ruleId: RULE_ID_SCHEMA,
        ...AI_TRAINING_EDIT_PROPERTIES,
        status: { type: "string", enum: [...AI_TRAINING_RULE_SETTABLE_STATUSES] },
      },
      required: ["ruleId"],
      additionalProperties: false,
    },
    requiredScopes: ["write"],
    handler: (args, ctx) =>
      run(async () => {
        const ruleId = requireId(args?.ruleId, "ruleId");
        const { ruleId: _ruleId, ...fields } = args ?? {};
        const input = parseAiTrainingRuleUpdate(fields);
        // Deleted rules stay deleted: check visibility before updating.
        await getMemoryForUser(ctx.userId, ruleId, "id");
        const row = await updateMemoryForUser(ctx.userId, ruleId, input);
        return toResult(toAiTrainingRule(row));
      }),
  },
  {
    name: "delete_ai_training_rule",
    title: "Delete an AI training rule",
    description:
      "Delete one of the user's AI training rules (AI Memory). This is a soft delete, the same as deleting it in the app: the AI stops using it and it disappears from lists.",
    inputSchema: {
      type: "object",
      properties: { ruleId: RULE_ID_SCHEMA },
      required: ["ruleId"],
      additionalProperties: false,
    },
    requiredScopes: ["write"],
    handler: (args, ctx) =>
      run(async () =>
        toResult(
          await softDeleteMemoryForUser(ctx.userId, requireId(args?.ruleId, "ruleId"), {
            requireExisting: true,
          }),
        ),
      ),
  },
];
