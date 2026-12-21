/**
 * Account Center (myaccount.theportlandcompany.com) client — the ONLY module
 * in Forge that talks to Account Center's storage endpoints.
 *
 *   POST /api/storage/provision          { email, appId }        -> emails a 6-digit code
 *   POST /api/storage/provision/verify   { email, code, name?, appId? } -> { clientId, token }
 *   GET  /api/storage/account            (Bearer tpc_live_ token) -> balance / usage / card / ...
 *
 * Base URL: ACCOUNT_CENTER_BASE_URL (server env), default
 * https://myaccount.theportlandcompany.com. Server-only: tokens never reach the
 * browser, so this module must not be imported from a client component.
 * Every function takes an optional `fetchImpl` / `baseUrl` so tests can mock it.
 */

export const DEFAULT_ACCOUNT_CENTER_BASE_URL =
  "https://myaccount.theportlandcompany.com";

/** The appId Account Center's trusted registry (lib/apps.ts) knows SSS by. */
export const SSS_APP_ID = "snap-shoot-share";

export function getAccountCenterBaseUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  const raw = env.ACCOUNT_CENTER_BASE_URL?.trim();
  return (raw || DEFAULT_ACCOUNT_CENTER_BASE_URL).replace(/\/+$/, "");
}

/** Where the org admin goes to prepay / top up (Account Center billing page). */
export function getAccountCenterTopUpUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  return `${getAccountCenterBaseUrl(env)}/storage`;
}

export class AccountCenterError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "AccountCenterError";
  }
}

export interface AccountCenterOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface ProvisionResult {
  clientId: string;
  token: string;
}

export interface AccountSummary {
  balanceCredits: number;
  balanceDollars: number;
  email: string | null;
  card: { brand: string | null; last4: string | null } | null;
  autoTopUp: {
    enabled: boolean;
    thresholdCredits: number;
    packageId: string | null;
  } | null;
  raw: Record<string, unknown>;
}

async function call(
  path: string,
  init: RequestInit,
  opts: AccountCenterOptions,
): Promise<Record<string, unknown>> {
  const f = opts.fetchImpl ?? fetch;
  const base = (opts.baseUrl ?? getAccountCenterBaseUrl()).replace(/\/+$/, "");
  let res: Response;
  try {
    res = await f(`${base}${path}`, init);
  } catch {
    throw new AccountCenterError("Could not reach Account Center", 502);
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const msg =
      typeof body.error === "string" && body.error
        ? body.error
        : `Account Center request failed (${res.status})`;
    throw new AccountCenterError(msg, res.status);
  }
  return body;
}

/** Step 1: email a 6-digit verification code to the org admin. */
export async function requestProvisionCode(
  email: string,
  opts: AccountCenterOptions = {},
  appId: string = SSS_APP_ID,
): Promise<void> {
  await call(
    "/api/storage/provision",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, appId }),
    },
    opts,
  );
}

/** Step 2: verify the code; Account Center mints the account + tpc_live_ token. */
export async function verifyProvisionCode(
  input: { email: string; code: string; name?: string },
  opts: AccountCenterOptions = {},
  appId: string = SSS_APP_ID,
): Promise<ProvisionResult> {
  const body = await call(
    "/api/storage/provision/verify",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, appId }),
    },
    opts,
  );
  const clientId = typeof body.clientId === "string" ? body.clientId : "";
  const token = typeof body.token === "string" ? body.token : "";
  if (!clientId || !token) {
    throw new AccountCenterError("Account Center returned no account", 502);
  }
  return { clientId, token };
}

/** Balance + billing summary for the account the token belongs to. */
export async function getAccountSummary(
  token: string,
  opts: AccountCenterOptions = {},
): Promise<AccountSummary> {
  const body = await call(
    "/api/storage/account",
    { method: "GET", headers: { Authorization: `Bearer ${token}` } },
    opts,
  );
  const card = body.card as AccountSummary["card"] | undefined;
  const top = (body.autoTopUp ?? body.auto_top_up) as
    | AccountSummary["autoTopUp"]
    | undefined;
  return {
    balanceCredits: Number(body.balanceCredits) || 0,
    balanceDollars: Number(body.balanceDollars) || 0,
    email: typeof body.email === "string" ? body.email : null,
    card: card ?? null,
    autoTopUp: top ?? null,
    raw: body,
  };
}
