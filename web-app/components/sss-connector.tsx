'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { describeBalance, type BalanceView } from '@/lib/media-storage/balance'
import { SssBalancePanel } from '@/components/sss-balance-panel'

/**
 * Snap, Shoot, Share connector for ONE organization: register-from-Forge
 * (email -> 6-digit code -> token stored encrypted server-side) plus balance.
 * All Account Center traffic goes through /api/organizations/[id]/media-storage
 * routes; the token never reaches the browser. A hand-pasted token remains
 * available in Organization settings -> Details (Media Storage).
 */

interface Props {
  organizationId: string
  canManage: boolean
  defaultEmail?: string
}

interface Status {
  configured: boolean
  clientId: string | null
}

interface BalanceResponse {
  balance: BalanceView
  topUpUrl: string
}

const input =
  'w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-white placeholder-zinc-500 focus:border-theme-primary focus:outline-none disabled:opacity-50 text-sm'

export function SssConnector({ organizationId, canManage, defaultEmail = '' }: Props) {
  const base = `/api/organizations/${organizationId}/media-storage`
  const [status, setStatus] = useState<Status | null>(null)
  const [bal, setBal] = useState<BalanceResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [email, setEmail] = useState(defaultEmail)
  const [code, setCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const sres = await fetch(base)
      if (!sres.ok) throw new Error('Failed to load storage status')
      const sdata = await sres.json()
      setStatus({
        configured: !!sdata?.settings?.configured,
        clientId: sdata?.settings?.clientId ?? null,
      })
      const bres = await fetch(`${base}/account`)
      if (bres.ok) setBal(await bres.json())
      else setBal(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load')
    } finally {
      setLoading(false)
    }
  }, [base])

  useEffect(() => {
    void load()
  }, [load])

  const post = async (payload: Record<string, unknown>) => {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`${base}/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || 'Request failed')
      return j
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed')
      return null
    } finally {
      setBusy(false)
    }
  }

  const sendCode = async () => {
    if (await post({ step: 'start', email })) setCodeSent(true)
  }
  const verify = async () => {
    if (await post({ step: 'verify', email, code })) {
      setCode('')
      setCodeSent(false)
      await load()
    }
  }

  const balance =
    bal?.balance ??
    describeBalance({ configured: !!status?.configured, balanceCredits: null })
  const topUpUrl = bal?.topUpUrl ?? 'https://myaccount.theportlandcompany.com/storage'

  return (
    <div data-testid="sss-connector" className="space-y-3">
      {loading ? (
        <div className="flex items-center gap-2 text-xs text-zinc-500">
          <Loader2 className="w-3 h-3 animate-spin" /> Loading…
        </div>
      ) : (
        <>
          <SssBalancePanel balance={balance} topUpUrl={topUpUrl} />
          {!status?.configured && canManage && (
            <div className="space-y-2">
              <label className="block text-xs text-zinc-400">Admin email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={busy || codeSent}
                placeholder="admin@yourcompany.com"
                className={input}
              />
              {codeSent && (
                <>
                  <label className="block text-xs text-zinc-400">
                    6-digit code from your email
                  </label>
                  <input
                    inputMode="numeric"
                    maxLength={6}
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                    disabled={busy}
                    className={`${input} font-mono`}
                  />
                </>
              )}
              <button
                onClick={codeSent ? verify : sendCode}
                disabled={busy || !email.trim() || (codeSent && code.length !== 6)}
                className="px-3 py-1.5 bg-theme-primary text-white rounded-lg text-sm hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                {codeSent ? 'Verify and register' : 'Email me a code'}
              </button>
            </div>
          )}
          {!status?.configured && !canManage && (
            <p className="text-xs text-zinc-500">
              Only an organization owner or admin can register storage.
            </p>
          )}
          {status?.configured && status.clientId && (
            <p className="text-xs text-zinc-500">
              Account <span className="font-mono">{status.clientId}</span>
            </p>
          )}
        </>
      )}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  )
}
