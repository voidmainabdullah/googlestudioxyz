import { format } from 'date-fns'
import { Badge } from '#/components/ui/misc'
import { api } from '#/lib/api'
import type { BulkOutput, Health, KeyStatus } from '#/server/config/service'
import type { AuditRow } from '#/server/config/store'
import type { TestResult } from '#/server/config/testers'

export type { BulkOutput, Health, KeyStatus, AuditRow, TestResult }
export interface ConfigList {
  keys: KeyStatus[]
  groups: Record<string, string>
  health: Health
}

const base = '/api/owner/runtime-config'
export const cfgPost = <T = any>(path: string, body: unknown) => api<T>(`${base}/${path}`, { method: 'POST', body })
export const cfgDelete = <T = any>(key: string, body: unknown) => api<T>(`${base}/key/${encodeURIComponent(key)}`, { method: 'DELETE', body })
export const CONFIG_PATH = base

export const GREEN = '#34a853'
export const RED = '#ea4335'
export const AMBER = '#f9ab00'
export const BLUE = '#4f46e5'

export const when = (iso: string | null | undefined, f = 'MMM d, yyyy HH:mm') => {
  const d = iso ? new Date(iso) : null
  return d && !Number.isNaN(d.getTime()) ? format(d, f) : '—'
}

/** dotenv text for a set of values; quotes and backslashes are escaped so the server parser reads them back exactly */
export const toDotenv = (values: Record<string, string>) => Object.entries(values).map(([k, v]) => `${k}="${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join('\n')

export function SourceBadge({ k }: { k: Pick<KeyStatus, 'source' | 'activeVersion' | 'usingFallback' | 'unreadable'> }) {
  if (k.unreadable) return <Badge color={RED}>Owner value unreadable</Badge>
  if (k.source === 'owner') return <Badge color={BLUE}>Owner-managed · v{k.activeVersion}</Badge>
  if (k.source === 'platform') return <Badge color={AMBER}>Whop runtime</Badge>
  if (k.source === 'deployment') return <Badge>Deployment</Badge>
  if (k.usingFallback) return <Badge>Using {k.usingFallback}</Badge>
  return <Badge color={RED}>Not set</Badge>
}

const MANAGEMENT: Record<KeyStatus['management'], string | null> = { dynamic: null, platform: 'Platform-managed', bootstrap: 'Bootstrap only', deployment: 'Deployment only' }
export function ManagementBadge({ m }: { m: KeyStatus['management'] }) {
  const label = MANAGEMENT[m]
  return label ? <Badge>{label}</Badge> : null
}

export function TestLine({ t }: { t: { ok: boolean; message: string | null; at?: string | null } | null | undefined }) {
  if (!t) return null
  return (
    <div className="text-xs" role="status">
      <span style={{ color: t.ok ? GREEN : RED }} className="font-medium">{t.ok ? 'Passed' : 'Failed'}</span>
      <span className="text-muted"> · {t.message}{t.at ? ` · ${when(t.at, 'MMM d, HH:mm')}` : ''}</span>
    </div>
  )
}
