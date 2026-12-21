'use client'

import { useState } from 'react'
import { HardDrive, Bug } from 'lucide-react'
import { CONNECTOR_CATALOG } from '@/lib/connectors/catalog'
import { SssConnector } from '@/components/sss-connector'
import { DevnotesInstallBanner } from '@/components/devnotes-install-banner'

export interface ConnectorOrg {
  id: string
  name: string
  /** Caller may register/manage storage (owner or admin). */
  canManage: boolean
}

/**
 * Settings -> Connectors: product add-ons per organization. Today: Snap, Shoot,
 * Share (register + prepaid balance) and DevNotes (install CTA).
 */
export function ConnectorsSettings({
  organizations,
  defaultEmail,
}: {
  organizations: ConnectorOrg[]
  defaultEmail?: string
}) {
  const [orgId, setOrgId] = useState(organizations[0]?.id ?? '')
  const org = organizations.find((o) => o.id === orgId)

  return (
    <div data-testid="connectors-settings" className="space-y-4">
      {CONNECTOR_CATALOG.map((c) => (
        <div
          key={c.id}
          data-connector={c.id}
          className="bg-zinc-900 rounded-lg p-6 border border-zinc-800"
        >
          <div className="flex items-center gap-2 mb-1">
            {c.id === 'devnotes' ? (
              <Bug className="w-4 h-4 text-zinc-400" />
            ) : (
              <HardDrive className="w-4 h-4 text-zinc-400" />
            )}
            <h3 className="text-sm font-medium">{c.name}</h3>
          </div>
          <p className="text-xs text-zinc-500 mb-4">{c.description}</p>
          {c.id === 'devnotes' && <DevnotesInstallBanner />}
          {c.id === 'snap-shoot-share' &&
            (organizations.length === 0 ? (
              <p className="text-xs text-zinc-500">
                Create an organization to register storage.
              </p>
            ) : (
              <div className="space-y-3">
                {organizations.length > 1 && (
                  <select
                    value={orgId}
                    onChange={(e) => setOrgId(e.target.value)}
                    aria-label="Organization"
                    className="px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-white text-sm"
                  >
                    {organizations.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                )}
                {org && (
                  <SssConnector
                    key={org.id}
                    organizationId={org.id}
                    canManage={org.canManage}
                    defaultEmail={defaultEmail}
                  />
                )}
              </div>
            ))}
        </div>
      ))}
    </div>
  )
}
