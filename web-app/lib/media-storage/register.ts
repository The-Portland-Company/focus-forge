import {
  requestProvisionCode,
  verifyProvisionCode,
  type AccountCenterOptions,
} from "@/lib/account-center/client";
import { buildStoredDoc, type OrgMediaStorageStored } from "./config";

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
 * TODO(H2): after this link is stored, the TPC-Auth-sub <-> client_id ledger
 * bridge is created by the separate H2 part. Do not add it here.
 */
export async function completeRegistration(
  body: { email?: unknown; code?: unknown; name?: unknown },
  previousRaw: unknown,
  opts: AccountCenterOptions = {},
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
  return buildStoredDoc({ token, clientId, label: name || undefined }, previousRaw);
}
