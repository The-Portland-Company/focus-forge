// Pure input validation for the rules MCP tools (lib/mcp/tools/rules.ts).
//
// The web routes for email rules and AI memories accept their bodies almost
// unchecked (bad enums surface as a DB CHECK 500, or not at all for the JSON
// condition/action columns). An MCP caller is a model, so these tools validate
// strictly up front and return a clear message instead. Kept free of server
// imports so it is unit-testable without Supabase.
import type { EmailRuleAction, EmailRuleCondition } from "@/lib/types";
import { MEMORY_TYPES, type MemoryType } from "@/lib/ai-memory/types";

export const RULE_CONDITION_FIELDS = [
  "sender_email",
  "sender_domain",
  "subject",
  "body",
  "mailbox",
  "participant",
] as const satisfies readonly EmailRuleCondition["field"][];

export const RULE_CONDITION_OPERATORS = [
  "contains",
  "equals",
  "ends_with",
  "starts_with",
  "matches",
] as const satisfies readonly EmailRuleCondition["operator"][];

export const RULE_ACTION_TYPES = [
  "quarantine",
  "always_delete",
  "mark_read",
  "archive",
  "spam",
  "never_spam",
  "assign_mailbox_owner",
  "require_project",
  "generate_tasks",
  "set_classification",
  "set_inbox_tab",
  "skip_ai",
] as const satisfies readonly EmailRuleAction["type"][];

// Mirrors CLASSIFICATION_VALUES in lib/email-inbox/triage/evaluate.ts.
export const RULE_CLASSIFICATION_VALUES = [
  "unknown",
  "actionable",
  "newsletter",
  "spam",
  "waiting",
  "reference",
  "transactional",
] as const;

export const RULE_MATCH_MODES = ["all", "any"] as const;
export const RULE_SOURCES = ["user", "system", "ai_training"] as const;

// Statuses a caller may set on an AI training rule. "deleted" is reached only
// through the delete tool (a soft delete), never through update.
export const AI_TRAINING_RULE_SETTABLE_STATUSES = ["active", "archived"] as const;
export const AI_TRAINING_RULE_LIST_STATUSES = ["active", "archived", "all"] as const;

const MAX_NAME = 200;
const MAX_TEXT = 4000;
const MAX_ITEMS = 50;

export class RuleInputError extends Error {}

function fail(message: string): never {
  throw new RuleInputError(message);
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const oneOf = <T extends string>(
  value: unknown,
  allowed: readonly T[],
  label: string,
): T => {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    fail(`${label} must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
};

export const requireId = (value: unknown, label: string): string => {
  if (typeof value !== "string" || value.trim().length === 0) {
    fail(`${label} is required`);
  }
  return (value as string).trim();
};

export const requireText = (
  value: unknown,
  label: string,
  max = MAX_TEXT,
): string => {
  if (typeof value !== "string" || value.trim().length === 0) {
    fail(`${label} is required`);
  }
  const text = (value as string).trim();
  if (text.length > max) fail(`${label} must be at most ${max} characters`);
  return text;
};

const optionalText = (
  value: unknown,
  label: string,
  max = MAX_TEXT,
): string | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") fail(`${label} must be a string`);
  const text = (value as string).trim();
  if (text.length > max) fail(`${label} must be at most ${max} characters`);
  return text.length > 0 ? text : null;
};

const optionalBoolean = (value: unknown, label: string): boolean | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") fail(`${label} must be true or false`);
  return value as boolean;
};

const optionalPriority = (value: unknown): number | undefined => {
  if (value === undefined) return undefined;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 100000
  ) {
    fail("priority must be a whole number from 0 to 100000 (lower runs first)");
  }
  return value as number;
};

export function parseRuleConditions(value: unknown): EmailRuleCondition[] {
  if (!Array.isArray(value) || value.length === 0) {
    // An empty condition list matches every message, so it is never allowed.
    fail("conditions must be a non-empty array");
  }
  const list = value as unknown[];
  if (list.length > MAX_ITEMS) fail(`conditions may have at most ${MAX_ITEMS} items`);
  return list.map((raw, index) => {
    if (!isPlainObject(raw)) fail(`conditions[${index}] must be an object`);
    const item = raw as Record<string, unknown>;
    return {
      field: oneOf(item.field, RULE_CONDITION_FIELDS, `conditions[${index}].field`),
      operator: oneOf(
        item.operator,
        RULE_CONDITION_OPERATORS,
        `conditions[${index}].operator`,
      ),
      value: requireText(item.value, `conditions[${index}].value`, 1000),
    };
  });
}

export function parseRuleActions(value: unknown): EmailRuleAction[] {
  if (!Array.isArray(value) || value.length === 0) {
    fail("actions must be a non-empty array");
  }
  const list = value as unknown[];
  if (list.length > MAX_ITEMS) fail(`actions may have at most ${MAX_ITEMS} items`);
  return list.map((raw, index) => {
    if (!isPlainObject(raw)) fail(`actions[${index}] must be an object`);
    const item = raw as Record<string, unknown>;
    const type = oneOf(item.type, RULE_ACTION_TYPES, `actions[${index}].type`);
    const label = `actions[${index}].value`;
    if (type === "set_classification") {
      return { type, value: oneOf(item.value, RULE_CLASSIFICATION_VALUES, label) };
    }
    if (type === "set_inbox_tab") {
      return { type, value: requireText(item.value, label, 200) };
    }
    const actionValue = item.value;
    if (
      actionValue !== undefined &&
      actionValue !== null &&
      typeof actionValue !== "string" &&
      typeof actionValue !== "number" &&
      typeof actionValue !== "boolean"
    ) {
      fail(`${label} must be a string, number, boolean or null`);
    }
    return actionValue === undefined
      ? { type }
      : { type, value: actionValue as EmailRuleAction["value"] };
  });
}

export type DeterministicRuleCreateInput = {
  name: string;
  description: string | null;
  mailboxId: string | null;
  priority: number;
  matchMode: (typeof RULE_MATCH_MODES)[number];
  stopProcessing: boolean;
  isActive: boolean;
  conditions: EmailRuleCondition[];
  actions: EmailRuleAction[];
  groupKey: string | null;
};

export function parseDeterministicRuleCreate(
  args: Record<string, unknown>,
): DeterministicRuleCreateInput {
  return {
    name: requireText(args.name, "name", MAX_NAME),
    description: optionalText(args.description, "description") ?? null,
    mailboxId:
      args.mailboxId === undefined || args.mailboxId === null
        ? null
        : requireId(args.mailboxId, "mailboxId"),
    priority: optionalPriority(args.priority) ?? 100,
    matchMode:
      args.matchMode === undefined
        ? "all"
        : oneOf(args.matchMode, RULE_MATCH_MODES, "matchMode"),
    // Same default the Code Rules panel uses for a new rule.
    stopProcessing: optionalBoolean(args.stopProcessing, "stopProcessing") ?? true,
    isActive: optionalBoolean(args.isActive, "isActive") ?? true,
    conditions: parseRuleConditions(args.conditions),
    actions: parseRuleActions(args.actions),
    groupKey: optionalText(args.groupKey, "groupKey", 100) ?? null,
  };
}

export type DeterministicRuleUpdateInput = Partial<
  Omit<DeterministicRuleCreateInput, "mailboxId" | "description" | "groupKey">
> & {
  description?: string | null;
  groupKey?: string | null;
};

export function parseDeterministicRuleUpdate(
  args: Record<string, unknown>,
): DeterministicRuleUpdateInput {
  const update: DeterministicRuleUpdateInput = {};
  if (args.name !== undefined) update.name = requireText(args.name, "name", MAX_NAME);
  if (args.description !== undefined) {
    update.description = optionalText(args.description, "description") ?? null;
  }
  const priority = optionalPriority(args.priority);
  if (priority !== undefined) update.priority = priority;
  if (args.matchMode !== undefined) {
    update.matchMode = oneOf(args.matchMode, RULE_MATCH_MODES, "matchMode");
  }
  const stop = optionalBoolean(args.stopProcessing, "stopProcessing");
  if (stop !== undefined) update.stopProcessing = stop;
  const active = optionalBoolean(args.isActive, "isActive");
  if (active !== undefined) update.isActive = active;
  if (args.conditions !== undefined) update.conditions = parseRuleConditions(args.conditions);
  if (args.actions !== undefined) update.actions = parseRuleActions(args.actions);
  if (args.groupKey !== undefined) {
    update.groupKey = optionalText(args.groupKey, "groupKey", 100) ?? null;
  }
  if (Object.keys(update).length === 0) fail("Nothing to update");
  return update;
}

export type AiTrainingRuleCreateInput = {
  memoryType: MemoryType;
  inputText: string;
  normalizedSummary: string | null;
  outcome: Record<string, unknown>;
};

const parseOutcome = (value: unknown): Record<string, unknown> => {
  if (value === undefined || value === null) return {};
  if (typeof value === "string") {
    const note = value.trim();
    // The AI Memory tab wraps plain-text outcomes the same way.
    return note ? { note } : {};
  }
  if (!isPlainObject(value)) fail("outcome must be an object or a short note");
  if (JSON.stringify(value).length > MAX_TEXT) {
    fail(`outcome must be at most ${MAX_TEXT} characters as JSON`);
  }
  return value as Record<string, unknown>;
};

export function parseAiTrainingRuleCreate(
  args: Record<string, unknown>,
): AiTrainingRuleCreateInput {
  return {
    memoryType: oneOf(args.memoryType, MEMORY_TYPES, "memoryType"),
    inputText: requireText(args.inputText, "inputText"),
    normalizedSummary: optionalText(args.normalizedSummary, "normalizedSummary") ?? null,
    outcome: parseOutcome(args.outcome),
  };
}

export type AiTrainingRuleUpdateInput = {
  memoryType?: MemoryType;
  inputText?: string;
  normalizedSummary?: string;
  outcome?: Record<string, unknown>;
  status?: (typeof AI_TRAINING_RULE_SETTABLE_STATUSES)[number];
};

export function parseAiTrainingRuleUpdate(
  args: Record<string, unknown>,
): AiTrainingRuleUpdateInput {
  const update: AiTrainingRuleUpdateInput = {};
  if (args.memoryType !== undefined) {
    update.memoryType = oneOf(args.memoryType, MEMORY_TYPES, "memoryType");
  }
  if (args.inputText !== undefined) update.inputText = requireText(args.inputText, "inputText");
  if (args.normalizedSummary !== undefined) {
    update.normalizedSummary = requireText(args.normalizedSummary, "normalizedSummary");
  }
  if (args.outcome !== undefined) update.outcome = parseOutcome(args.outcome);
  if (args.status !== undefined) {
    update.status = oneOf(args.status, AI_TRAINING_RULE_SETTABLE_STATUSES, "status");
  }
  if (Object.keys(update).length === 0) fail("Nothing to update");
  return update;
}
