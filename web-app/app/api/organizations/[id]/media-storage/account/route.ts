import { NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { authorizeOrgAdmin } from "@/lib/media-storage/authorize";
import { resolveStorageAccount } from "@/lib/media-storage/config";
import { describeBalance } from "@/lib/media-storage/balance";
import {
  getAccountCenterTopUpUrl,
  getAccountSummary,
} from "@/lib/account-center/client";

/**
 * Balance for the org's SSS account, read server-side from Account Center with
 * the org's decrypted token. Returns balance + top-up link only; no token.
 */

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, props: Ctx) {
  try {
    const { id } = await props.params;
    const auth = await authorizeOrgAdmin(id);
    if (auth.errorResponse) return auth.errorResponse;

    const { data, error } = await getAdminClient()
      .from("organizations")
      .select("media_storage")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      return NextResponse.json({ error: "Organization not found" }, { status: 404 });
    }

    const topUpUrl = getAccountCenterTopUpUrl();
    const account = resolveStorageAccount(
      (data as { media_storage?: unknown }).media_storage,
    );
    if (!account) {
      return NextResponse.json({
        balance: describeBalance({ configured: false, balanceCredits: null }),
        balanceCredits: null,
        balanceDollars: null,
        topUpUrl,
      });
    }

    try {
      const summary = await getAccountSummary(account.token);
      return NextResponse.json({
        balance: describeBalance({
          configured: true,
          balanceCredits: summary.balanceCredits,
          balanceDollars: summary.balanceDollars,
        }),
        balanceCredits: summary.balanceCredits,
        balanceDollars: summary.balanceDollars,
        topUpUrl,
      });
    } catch {
      return NextResponse.json({
        balance: describeBalance({ configured: true, balanceCredits: null }),
        balanceCredits: null,
        balanceDollars: null,
        topUpUrl,
      });
    }
  } catch (error) {
    console.error("Error loading media storage balance:", error);
    return NextResponse.json({ error: "Failed to load balance" }, { status: 500 });
  }
}
