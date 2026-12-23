/**
 * Build the Resend `from` value. RESEND_FROM_EMAIL is sometimes configured as a
 * full mailbox ("Name <addr@example.com>"); wrapping that again produced an
 * invalid `from` and every send failed with a 422. Use it verbatim in that case.
 */
export function buildFromAddress(email: string, name: string): string {
  const trimmed = email.trim();
  if (/<[^<>\s]+@[^<>\s]+>\s*$/.test(trimmed)) return trimmed;
  return `${name} <${trimmed}>`;
}
