/**
 * Ledger bridge client (Workstream H2). Links the org's Snap Shoot Share
 * `client_id` to the registering admin's TPC Auth `sub` and Forge org id, and
 * mirrors the SSS wallet balance under that identity.
 *
 * Home of the mapping is TPC Auth (it owns `sub` and the Stripe credit
 * ledger): POST/GET /api/billing/storage-link, POST .../mirror. The admin's own
 * TPC access token is the credential, so the `sub` is derived and verified by
 * TPC Auth, never asserted by Forge. Server-only. Nothing here charges anyone
 * or touches Stripe/Zoho; every function takes fetchImpl/baseUrl for tests.
 */
import { resolveIssuer } from "@/src/vendor/tpc-auth/types";

export type LedgerLinkState = "linked" | "pending_sub";

/** Stored on organizations.media_storage.ledgerLink (no secrets). */
export interface LedgerLink {
  state: LedgerLinkState;
  /** Why the sub half is pending (only when state = pending_sub). */
  pendingReason?: "no_access_token" | "link_failed";
  updatedAt: string;
}

export interface BridgeOptions {
  /** TPC Auth issuer base URL; defaults to resolveIssuer(). */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

function base(opts: BridgeOptions): string {
  return (opts.baseUrl ?? resolveIssuer()).replace(/\/+$/, "");
}

function pending(reason: NonNullable<LedgerLink["pendingReason"]>): LedgerLink {
  return { state: "pending_sub", pendingReason: reason, updatedAt: new Date().toISOString() };
}

/**
 * Create the sub <-> client_id <-> org mapping. NEVER throws and never fails
 * registration: with no token, or any TPC Auth error, it returns the pending
 * state so the org <-> client_id half (already stored locally) stays valid and
 * the sub half can be completed later by calling this again (idempotent).
 */
export async function linkLedger(
  input: { orgId: string; clientId: string; accessToken?: string | null },
  opts: BridgeOptions = {},
): Promise<LedgerLink> {
  if (!input.accessToken) return pending("no_access_token");
  try {
    const res = await (opts.fetchImpl ?? fetch)(`${base(opts)}/api/billing/storage-link`, {
      method: "POST",
      headers: { authorization: `Bearer ${input.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ sss_client_id: input.clientId, forge_org_id: input.orgId }),
    });
    if (res.ok) return { state: "linked", updatedAt: new Date().toISOString() };
    return pending("link_failed");
  } catch {
    return pending("link_failed");
  }
}

/**
 * Push the SSS wallet reading (already fetched from Account Center GET
 * /api/storage/account) to TPC Auth, which reconciles + mirrors it. Best
 * effort: returns false instead of throwing. Display only; moves no money.
 */
export async function mirrorBalance(
  input: { clientId: string; balanceCredits: number; balanceDollars: number; accessToken?: string | null },
  opts: BridgeOptions = {},
): Promise<boolean> {
  if (!input.accessToken) return false;
  try {
    const res = await (opts.fetchImpl ?? fetch)(`${base(opts)}/api/billing/storage-link/mirror`, {
      method: "POST",
      headers: { authorization: `Bearer ${input.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        sss_client_id: input.clientId,
        balance_credits: input.balanceCredits,
        balance_dollars: input.balanceDollars,
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
