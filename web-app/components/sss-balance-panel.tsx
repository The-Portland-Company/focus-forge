import type { BalanceView } from '@/lib/media-storage/balance'

/** Presentational balance + prepay link for the SSS connector. */
export function SssBalancePanel({
  balance,
  topUpUrl,
}: {
  balance: BalanceView
  topUpUrl: string
}) {
  const tone =
    balance.state === 'funded'
      ? 'text-green-400'
      : balance.state === 'unavailable'
        ? 'text-zinc-400'
        : 'text-amber-400'
  const cta =
    balance.state === 'unregistered'
      ? null
      : balance.state === 'funded'
        ? 'Top up balance'
        : 'Prepay balance'
  return (
    <div data-testid="sss-balance" data-state={balance.state} className="space-y-1">
      <p className={`text-sm font-medium ${tone}`}>{balance.label}</p>
      <p className="text-xs text-zinc-400">{balance.message}</p>
      {cta && (
        <a
          href={topUpUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-block text-xs text-theme-primary hover:underline"
        >
          {cta} in Account Center
        </a>
      )}
    </div>
  )
}
