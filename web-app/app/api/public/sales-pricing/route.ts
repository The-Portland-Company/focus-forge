import { NextResponse } from "next/server";
import { getSalesPricing } from "@/lib/pricing/sales-pricing";

// GET /api/public/sales-pricing
//
// PUBLIC — no auth. Serves Focus: Forge's live subscription pricing (read from
// the `pricing_plans` table at request time) so the marketing site can show the
// real price. Shares getSalesPricing() with the MCP tool get_sales_pricing, so
// both answer from the SAME database query — no second hardcoded copy.
//
// CORS: the only cross-origin consumer is the marketing site, so the allowed
// origin is pinned to it (not "*").

// Always run fresh on the server — prices must reflect the DB, never a build
// snapshot or a CDN-cached payload.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ALLOWED_ORIGIN = "https://focusfactoryapp.com";

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  Vary: "Origin",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

// CORS preflight for the cross-origin GET from the marketing site.
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders });
}

export async function GET() {
  try {
    const pricing = await getSalesPricing();
    return NextResponse.json(pricing, {
      status: 200,
      headers: {
        ...corsHeaders,
        // Short shared-cache window; pricing changes are rare.
        "Cache-Control": "public, max-age=300, s-maxage=300",
      },
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load pricing" },
      { status: 500, headers: corsHeaders },
    );
  }
}
