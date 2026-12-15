import { ACCESS_MODES, type AccessMode } from "./token";
import { MAX_PASSCODE_LENGTH, MIN_PASSCODE_LENGTH } from "./access";

export const MAX_ALLOWED_EMAILS = 50;
const EMAIL_SHAPE = /^[^\s@<>(),;:"\\]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$/;

export interface AccessSettingsInput {
  access_mode?: AccessMode;
  allowed_emails?: string[];
  passcode?: string;
}

/** Owner-supplied settings, validated. Returns an error string, or the cleaned values. */
export function parseAccessSettings(body: unknown): { error: string } | { value: AccessSettingsInput } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const out: AccessSettingsInput = {};
  if (b.access_mode !== undefined) {
    if (typeof b.access_mode !== "string" || !(ACCESS_MODES as readonly string[]).includes(b.access_mode)) {
      return { error: "Unknown access mode" };
    }
    out.access_mode = b.access_mode as AccessMode;
  }
  if (b.allowed_emails !== undefined) {
    if (!Array.isArray(b.allowed_emails) || b.allowed_emails.length > MAX_ALLOWED_EMAILS) {
      return { error: `Up to ${MAX_ALLOWED_EMAILS} email addresses` };
    }
    const seen = new Set<string>();
    for (const e of b.allowed_emails) {
      if (typeof e !== "string") return { error: "Invalid email address" };
      const v = e.trim().toLowerCase();
      if (v.length > 254 || !EMAIL_SHAPE.test(v)) return { error: `Invalid email address: ${e.slice(0, 60)}` };
      seen.add(v);
    }
    out.allowed_emails = [...seen];
  }
  if (b.passcode !== undefined && b.passcode !== "") {
    if (typeof b.passcode !== "string" || b.passcode.length < MIN_PASSCODE_LENGTH || b.passcode.length > MAX_PASSCODE_LENGTH) {
      return { error: `Passcode must be ${MIN_PASSCODE_LENGTH} to ${MAX_PASSCODE_LENGTH} characters` };
    }
    out.passcode = b.passcode;
  }
  return { value: out };
}

/** The row changes for a settings edit, given the current row (null on create). */
export function planAccessUpdate(
  input: AccessSettingsInput,
  current: { access_mode: AccessMode; passcode_hash: string | null; passcode_version: number } | null,
  hash: (passcode: string) => string,
): { error: string } | { patch: Record<string, unknown> } {
  const mode = input.access_mode ?? current?.access_mode ?? "members";
  const patch: Record<string, unknown> = { access_mode: mode };
  // The allow-list only applies in `emails` and `passcode` modes (listed emails
  // also pass a passcode link). In members/public mode it is cleared, not kept.
  if (mode === "members" || mode === "public") patch.allowed_emails = [];
  else if (input.allowed_emails !== undefined) patch.allowed_emails = input.allowed_emails;
  if (mode === "emails" && input.allowed_emails !== undefined && input.allowed_emails.length === 0) {
    return { error: "Add at least one email address" };
  }

  let version = current?.passcode_version ?? 0;
  if (input.passcode) {
    patch.passcode_hash = hash(input.passcode);
    // A new passcode clears any lockout: the owner's way to unlock a link.
    patch.passcode_failures = 0;
    patch.passcode_locked_until = null;
    patch.passcode_window_started = null;
    patch.passcode_window_attempts = 0;
    version += 1;
  } else if (mode !== "passcode" && current?.passcode_hash) {
    // Leaving passcode mode drops the stored passcode.
    patch.passcode_hash = null;
    version += 1;
  }
  if (current && input.access_mode && input.access_mode !== current.access_mode && patch.passcode_hash === undefined) {
    version += 1; // any mode change invalidates earlier unlock cookies
  }
  if (mode === "passcode" && !input.passcode && !current?.passcode_hash) {
    return { error: "Set a passcode" };
  }
  patch.passcode_version = version;
  return { patch };
}
