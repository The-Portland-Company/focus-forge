import {
  requestProvisionCode,
  verifyProvisionCode,
  type AccountCenterOptions,
} from "@/lib/account-center/client";
import { buildStoredDoc, type OrgMediaStorageStored } from "./config";
import { linkLedger, type BridgeOptions } from "./ledger-bridge";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class RegisterInputError extends Error {}

/** Step 1 — emails the org admin a 6-digit code. Nothing is stored yet. */
export async function startRegistration(
  body: { email?: unknown },
  opts: AccountCenterOptions = {},
): Promise<void> {
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!EMAIL_RE.test(email)) throw new RegisterInputError("A valid email is required.");
  await requestProvisionCode(email, opts);
}

/**
 * Step 2 — verifies the code and returns the document to persist into
 * organizations.media_storage. The returned tpc_live_ token is encrypted by
 * the SAME buildStoredDoc path used by hand-paste (AES-256-GCM via
 * encryptMailboxCredentials), and the client_id is linked to the org.
 *
 * H2 ledger bridge: once the client_id is known, the TPC-Auth-sub <-> client_id
 * <-> org mapping is created in TPC Auth using the admin's own access token
 * (`link`). It never fails registration: with no token or on any error the
 * document carries ledgerLink.state = "pending_sub".
 */
export async function completeRegistration(
  body: { email?: unknown; code?: unknown; name?: unknown },
  previousRaw: unknown,
  opts: AccountCenterOptions = {},
  link?: { orgId: string; accessToken?: string | null; bridge?: BridgeOptions },
): Promise<OrgMediaStorageStored> {
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const code = typeof body.code === "string" ? body.code.trim() : "";
  if (!EMAIL_RE.test(email)) throw new RegisterInputError("A valid email is required.");
  if (!/^\d{6}$/.test(code)) throw new RegisterInputError("Enter the 6-digit code we emailed you.");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const { clientId, token } = await verifyProvisionCode(
    { email, code, ...(name ? { name } : {}) },
    opts,
  );
  const ledgerLink = link
    ? await linkLedger({ orgId: link.orgId, clientId, accessToken: link.accessToken }, link.bridge)
    : undefined;
  return buildStoredDoc(
    { token, clientId, label: name || undefined, ...(ledgerLink ? { ledgerLink } : {}) },
    previousRaw,
  );
}
