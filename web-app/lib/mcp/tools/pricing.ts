// MCP pricing tool for Focus: Forge — always FREE / available to any verified
// identity (requiredScopes: ["read"]).
//
//  - get_sales_pricing : the current public subscription pricing.
//
// Returns the SAME shape as GET /api/public/sales-pricing, from the SAME
// database query (getSalesPricing), so there is never a second hardcoded copy
// of the numbers.
import type { McpTool, McpToolResult } from "@/lib/mcp/server/types";
import { getSalesPricing } from "@/lib/pricing/sales-pricing";

const toResult = (value: unknown): McpToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value ?? null) }],
  structuredContent: value as Record<string, unknown>,
});

const errorResult = (message: string): McpToolResult => ({
  content: [{ type: "text", text: message }],
  isError: true,
});

export const PRICING_MCP_TOOLS: McpTool[] = [
  {
    name: "get_sales_pricing",
    title: "Sales pricing",
    description:
      "Get the current public Focus: Forge subscription pricing: product name, currency, the lowest paid monthly price (startingMonthly), every plan (id, name, monthly price in USD, billing interval), and the pricing page URL. Read live from the pricing catalog. Always available.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    requiredScopes: ["read"],
    handler: async () => {
      try {
        const pricing = await getSalesPricing();
        return toResult(pricing);
      } catch (error) {
        return errorResult(
          error instanceof Error ? error.message : "Could not read sales pricing.",
        );
      }
    },
  },
];
