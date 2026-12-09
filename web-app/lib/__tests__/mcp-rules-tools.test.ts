/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { RULES_MCP_TOOLS, toAiTrainingRule } from "@/lib/mcp/tools/rules";
import { MCP_TOOLS, findMcpTool } from "@/lib/mcp/server/registry";
import {
  parseAiTrainingRuleCreate,
  parseAiTrainingRuleUpdate,
  parseDeterministicRuleCreate,
  parseDeterministicRuleUpdate,
  parseRuleActions,
  parseRuleConditions,
  RuleInputError,
} from "@/lib/mcp/tools/rules-validation";

const READ_ONLY = new Set([
  "list_deterministic_rules",
  "get_deterministic_rule",
  "list_ai_training_rules",
  "get_ai_training_rule",
]);

const ctx = { userId: "00000000-0000-0000-0000-000000000001" };

const validCondition = { field: "sender_domain", operator: "equals", value: "acme.com" };
const validAction = { type: "archive" };

test("exposes list/get/create/update/delete for both rule types", () => {
  const names = RULES_MCP_TOOLS.map((tool) => tool.name).sort();
  assert.deepEqual(names, [
    "create_ai_training_rule",
    "create_deterministic_rule",
    "delete_ai_training_rule",
    "delete_deterministic_rule",
    "get_ai_training_rule",
    "get_deterministic_rule",
    "list_ai_training_rules",
    "list_deterministic_rules",
    "update_ai_training_rule",
    "update_deterministic_rule",
  ]);
});

test("tool names are unique across the whole MCP registry", () => {
  const names = MCP_TOOLS.map((tool) => tool.name);
  assert.equal(new Set(names).size, names.length);
  for (const tool of RULES_MCP_TOOLS) {
    assert.ok(findMcpTool(tool.name), `${tool.name} registered`);
  }
});

test("every rules tool has a title, description, object schema and handler", () => {
  for (const tool of RULES_MCP_TOOLS) {
    assert.ok(tool.title, `${tool.name} title`);
    assert.ok(tool.description, `${tool.name} description`);
    assert.equal(tool.inputSchema.type, "object", `${tool.name} schema type`);
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} closed schema`);
    assert.equal(typeof tool.handler, "function");
  }
});

test("reads need only 'read'; writes need 'write' and are paid in the registry", () => {
  for (const tool of RULES_MCP_TOOLS) {
    if (READ_ONLY.has(tool.name)) {
      assert.deepEqual(tool.requiredScopes, ["read"], tool.name);
      assert.notEqual(findMcpTool(tool.name)?.paid, true, `${tool.name} free`);
    } else {
      assert.deepEqual(tool.requiredScopes, ["write"], tool.name);
      assert.equal(findMcpTool(tool.name)?.paid, true, `${tool.name} paid`);
    }
  }
});

test("rules tools never take an owner or organization from arguments", () => {
  for (const tool of RULES_MCP_TOOLS) {
    const props = Object.keys(
      (tool.inputSchema.properties as Record<string, unknown> | undefined) ?? {},
    );
    assert.equal(props.includes("userId"), false, tool.name);
    assert.equal(props.includes("organizationId"), false, tool.name);
  }
});

test("conditions: empty list, bad field and bad operator are rejected", () => {
  assert.throws(() => parseRuleConditions([]), RuleInputError);
  assert.throws(() => parseRuleConditions(undefined), RuleInputError);
  assert.throws(
    () => parseRuleConditions([{ ...validCondition, field: "from" }]),
    /conditions\[0\]\.field must be one of/,
  );
  assert.throws(
    () => parseRuleConditions([{ ...validCondition, operator: "like" }]),
    /operator must be one of/,
  );
  assert.throws(
    () => parseRuleConditions([{ ...validCondition, value: "  " }]),
    /value is required/,
  );
  assert.deepEqual(parseRuleConditions([{ ...validCondition, value: " acme.com " }]), [
    { field: "sender_domain", operator: "equals", value: "acme.com" },
  ]);
});

test("actions: types and value rules are enforced", () => {
  assert.throws(() => parseRuleActions([]), RuleInputError);
  assert.throws(() => parseRuleActions([{ type: "forward" }]), /type must be one of/);
  assert.throws(
    () => parseRuleActions([{ type: "set_classification", value: "urgent" }]),
    /value must be one of/,
  );
  assert.throws(() => parseRuleActions([{ type: "set_inbox_tab" }]), /value is required/);
  assert.throws(
    () => parseRuleActions([{ type: "archive", value: { nested: true } }]),
    /must be a string, number, boolean or null/,
  );
  assert.deepEqual(
    parseRuleActions([{ type: "archive" }, { type: "set_classification", value: "newsletter" }]),
    [{ type: "archive" }, { type: "set_classification", value: "newsletter" }],
  );
});

test("deterministic create applies the app's defaults", () => {
  const input = parseDeterministicRuleCreate({
    name: " Archive Acme ",
    conditions: [validCondition],
    actions: [validAction],
  });
  assert.equal(input.name, "Archive Acme");
  assert.equal(input.priority, 100);
  assert.equal(input.matchMode, "all");
  assert.equal(input.stopProcessing, true);
  assert.equal(input.isActive, true);
  assert.equal(input.mailboxId, null);
  assert.throws(
    () => parseDeterministicRuleCreate({ conditions: [validCondition], actions: [validAction] }),
    /name is required/,
  );
  assert.throws(
    () =>
      parseDeterministicRuleCreate({
        name: "x",
        priority: 1.5,
        conditions: [validCondition],
        actions: [validAction],
      }),
    /priority must be a whole number/,
  );
});

test("deterministic update keeps only given fields and rejects an empty update", () => {
  assert.deepEqual(parseDeterministicRuleUpdate({ isActive: false }), { isActive: false });
  assert.throws(() => parseDeterministicRuleUpdate({}), /Nothing to update/);
  assert.throws(() => parseDeterministicRuleUpdate({ matchMode: "some" }), /matchMode/);
});

test("AI training rule create/update validate memory type and status", () => {
  const created = parseAiTrainingRuleCreate({
    memoryType: "project_routing",
    inputText: "Invoices from Acme",
    outcome: "Billing project",
  });
  assert.deepEqual(created, {
    memoryType: "project_routing",
    inputText: "Invoices from Acme",
    normalizedSummary: null,
    outcome: { note: "Billing project" },
  });
  assert.throws(
    () => parseAiTrainingRuleCreate({ memoryType: "routing_preference", inputText: "x" }),
    /memoryType must be one of/,
  );
  assert.throws(
    () => parseAiTrainingRuleCreate({ memoryType: "project_routing" }),
    /inputText is required/,
  );
  assert.deepEqual(parseAiTrainingRuleUpdate({ status: "archived" }), { status: "archived" });
  assert.throws(() => parseAiTrainingRuleUpdate({ status: "deleted" }), /status must be one of/);
  assert.throws(() => parseAiTrainingRuleUpdate({}), /Nothing to update/);
});

test("invalid input returns an MCP error result before touching the database", async () => {
  const create = RULES_MCP_TOOLS.find((t) => t.name === "create_deterministic_rule")!;
  const result = await create.handler(
    { name: "Match everything", conditions: [], actions: [validAction] },
    ctx,
  );
  assert.equal(result.isError, true);
  assert.match((result.content[0] as { text: string }).text, /conditions must be a non-empty array/);

  const update = RULES_MCP_TOOLS.find((t) => t.name === "update_ai_training_rule")!;
  const updateResult = await update.handler({ ruleId: "abc", status: "deleted" }, ctx);
  assert.equal(updateResult.isError, true);

  const get = RULES_MCP_TOOLS.find((t) => t.name === "get_deterministic_rule")!;
  const getResult = await get.handler({}, ctx);
  assert.equal(getResult.isError, true);
  assert.match((getResult.content[0] as { text: string }).text, /ruleId is required/);
});

test("AI training rules are returned without the embedding vector", () => {
  const rule = toAiTrainingRule({
    id: "m1",
    memory_type: "email_categorization",
    input_text: "Receipts",
    normalized_summary: "Receipts are reference mail",
    outcome_json: { classification: "reference" },
    status: "active",
    source_type: "manual_memory",
    weight: "2",
    confidence: "0.7",
    source_count: 1,
    embedding: [0.1, 0.2],
    created_at: "2026-12-08T00:00:00Z",
    updated_at: "2026-12-08T00:00:00Z",
  });
  assert.equal("embedding" in rule, false);
  assert.equal(rule.weight, 2);
  assert.equal(rule.confidence, 0.7);
  assert.equal(rule.normalizedSummary, "Receipts are reference mail");
});
