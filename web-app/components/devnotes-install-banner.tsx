import { DEVNOTES_SALES_URL } from '@/lib/connectors/catalog'

/**
 * Reusable call-to-action advertising DevNotes. Presentational (no state, no
 * hooks) so it can be dropped into any Forge surface.
 */
export function DevnotesInstallBanner({
  href = DEVNOTES_SALES_URL,
  compact = false,
}: {
  href?: string
  compact?: boolean
}) {
  return (
    <div
      data-testid="devnotes-install-banner"
      className="flex items-center justify-between gap-4 rounded-lg border border-zinc-700 bg-zinc-800/60 px-4 py-3"
    >
      <div className="min-w-0">
        <p className="text-sm font-medium text-white">Add DevNotes to your site</p>
        {!compact && (
          <p className="text-xs text-zinc-400">
            Install the DevNotes widget so your team and clients can report
            issues from the live site.
          </p>
        )}
      </div>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="shrink-0 px-3 py-1.5 bg-theme-primary text-white rounded-lg text-sm hover:opacity-90"
      >
        Install DevNotes
      </a>
    </div>
  )
}
