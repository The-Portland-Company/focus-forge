export const DEFAULT_FROM_EMAIL = "noreply@focusforge.theportlandcompany.com";

const FULL_MAILBOX = /^[^<>]*<[^<>\s@]+@[^<>\s@]+>$/;
const BARE_ADDRESS = /^[^\s<>@,;:"()[\]\\]+@[^\s<>@,;:"()[\]\\]+$/;

function quoteName(name: string): string {
  return `"${name.replace(/[\\"]/g, "\\$&")}"`;
}

/**
 * Build the Resend `from` value.
 * - A full mailbox ("Name <addr@example.com>") is used verbatim; wrapping it again
 *   produced an invalid `from` and every send failed with a 422.
 * - A bare address is wrapped with the display name, always quoted (names such as
 *   "Focus: Forge" contain RFC 5322 specials).
 * - Empty, whitespace-only or malformed values fall back to the default address.
 */
export function buildFromAddress(email: string, name: string): string {
  const trimmed = (email ?? "").trim();
  if (FULL_MAILBOX.test(trimmed)) return trimmed;
  const address = BARE_ADDRESS.test(trimmed) ? trimmed : DEFAULT_FROM_EMAIL;
  return `${quoteName(name)} <${address}>`;
}
