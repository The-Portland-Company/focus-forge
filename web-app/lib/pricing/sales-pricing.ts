// Single source of truth for Focus: Forge public sales pricing.
//
// Both the public HTTP endpoint (app/api/public/sales-pricing/route.ts) and the
// MCP tool (lib/mcp/tools/pricing.ts) call getSalesPricing() so the numbers come
// from ONE database query — never a second hardcoded copy.
//
// Data lives in the `pricing_plans` table (migration
// supabase/migrations/20261211120000_pricing_plans.sql), which mirrors the real
// Stripe / TPC-Auth sale prices. Read through the service-role admin client, so
// the table can keep RLS closed to anon.
import { getAdminClient } from "@/lib/supabase/admin";

const PRICING_PAGE_URL = "https://focusforge.dev/pricing";
const PRODUCT_NAME = "Focus: Forge";

export interface SalesPricingPlan {
  id: string;
  name: string;
  monthly: number; // monthly price in whole USD dollars (e.g. 10 or 9.99)
  interval: "month";
}

export interface SalesPricing {
  product: string;
  currency: string; // ISO code, uppercase (e.g. "USD")
  startingMonthly: number; // lowest PAID plan's monthly price in USD
  plans: SalesPricingPlan[];
  url: string;
}

interface PricingPlanRow {
  id: string;
  name: string;
  monthly_cents: number;
  currency: string;
  interval: string;
  is_paid: boolean;
  sort_order: number;
  active: boolean;
}

const centsToDollars = (cents: number): number => Math.round(cents) / 100;

/**
 * Read the live Forge sales-pricing catalog and shape it into the public
 * contract. Reads only active plans, ordered by sort_order. `startingMonthly`
 * is the lowest monthly price among active PAID plans (what the marketing site
 * advertises as the entry price); if there are no paid plans it is 0.
 */
export async function getSalesPricing(): Promise<SalesPricing> {
  const supabase = getAdminClient();
  const { data, error } = await supabase
    .from("pricing_plans")
    .select("id,name,monthly_cents,currency,interval,is_paid,sort_order,active")
    .eq("active", true)
    .order("sort_order", { ascending: true });

  if (error) {
    throw new Error(`Failed to read pricing_plans: ${error.message}`);
  }

  const rows = (data ?? []) as PricingPlanRow[];

  const plans: SalesPricingPlan[] = rows.map((row) => ({
    id: row.id,
    name: row.name,
    monthly: centsToDollars(row.monthly_cents),
    interval: "month",
  }));

  const paidMonthlies = rows
    .filter((row) => row.is_paid && row.monthly_cents > 0)
    .map((row) => row.monthly_cents);
  const startingMonthly =
    paidMonthlies.length > 0 ? centsToDollars(Math.min(...paidMonthlies)) : 0;

  // Currency is uniform across the catalog today; surface the first plan's code
  // (uppercased to the ISO form the contract expects), defaulting to USD.
  const currency = (rows[0]?.currency ?? "usd").toUpperCase();

  return {
    product: PRODUCT_NAME,
    currency,
    startingMonthly,
    plans,
    url: PRICING_PAGE_URL,
  };
}
