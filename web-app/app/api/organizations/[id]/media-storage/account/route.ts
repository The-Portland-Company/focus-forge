import { NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { authorizeOrgAdmin } from "@/lib/media-storage/authorize";
import { resolveStorageAccount, type OrgMediaStorageStored } from "@/lib/media-storage/config";
import { describeBalance } from "@/lib/media-storage/balance";
import { getSessionAccessToken } from "@/lib/auth/tpc-session";
import { linkLedger, mirrorBalance } from "@/lib/media-storage/ledger-bridge";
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
      await syncLedgerBridge(id, (data as { media_storage?: unknown }).media_storage, summary);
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

/**
 * Best-effort H2 bridge sync on a successful balance read: complete a pending
 * sub link, then mirror the SSS balance under the admin's TPC Auth identity.
 * Never throws and never affects the response.
 */
async function syncLedgerBridge(
  orgId: string,
  rawDoc: unknown,
  summary: { balanceCredits: number; balanceDollars: number },
): Promise<void> {
  try {
    const doc = (rawDoc && typeof rawDoc === "object" ? rawDoc : {}) as OrgMediaStorageStored;
    if (!doc.clientId) return;
    const accessToken = await getSessionAccessToken();
    if (doc.ledgerLink?.state !== "linked") {
      const ledgerLink = await linkLedger({ orgId, clientId: doc.clientId, accessToken });
      if (ledgerLink.state !== "linked") return;
      await getAdminClient()
        .from("organizations")
        .update({ media_storage: { ...doc, ledgerLink } })
        .eq("id", orgId);
    }
    await mirrorBalance({
      clientId: doc.clientId,
      balanceCredits: summary.balanceCredits,
      balanceDollars: summary.balanceDollars,
      accessToken,
    });
  } catch {
    // The bridge is display-only; the balance response must not depend on it.
  }
}
