import { useEffect, useState } from 'react'
import { format } from 'date-fns'
import { Button } from '#/components/ui/Button'
import { Input } from '#/components/ui/controls'
import { Badge, Card, EmptyState, Spinner } from '#/components/ui/misc'
import { formatBytes } from '#/lib/storageQuota'
import { Loadable, useApiData } from '#/lib/useApiData'
import { SectionHeader } from './shared'

interface AuditLog { id: string; actor_email: string | null; action: string; entity: string; entity_id: string | null; previous_value: unknown; new_value: unknown; created_at: string }

const show = (v: unknown) => (v === null || v === undefined ? '—' : JSON.stringify(v, null, 1))
const when = (iso: string | null | undefined, f: string) => { const d = iso ? new Date(iso) : null; return d && !Number.isNaN(d.getTime()) ? format(d, f) : '—' }

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

const Refreshing = ({ on }: { on: boolean }) => (on ? <span className="inline-flex items-center gap-1.5 text-xs text-muted" role="status"><Spinner size={12} />Updating…</span> : null)

/** Read-only: nothing on this tab can be edited. */
export function AuditSection() {
  const [offset, setOffset] = useState(0)
  const [entity, setEntity] = useState('')
  const filter = useDebounced(entity.trim().toLowerCase())
  const valid = filter === '' || /^[a-z][a-z0-9_]{0,48}$/.test(filter)
  const q = useApiData<{ logs: AuditLog[]; total: number }>(`/api/owner/audit?limit=50&offset=${offset}${filter && valid ? `&entity=${encodeURIComponent(filter)}` : ''}`)
  return (
    <div>
      <SectionHeader
        readOnly
        title="Audit log"
        description="Every owner change: who, what, and the values before and after. Secrets are never recorded."
        actions={<><Refreshing on={q.loading && !!q.data} /><Input aria-label="Filter by entity" aria-invalid={!valid} className="w-44" placeholder="Filter, e.g. plans" value={entity} onChange={(e) => { setEntity(e.target.value); setOffset(0) }} /><Button size="sm" icon="RefreshCw" onClick={q.reload}>Refresh</Button></>}
      />
      <Loadable q={q}>
        {(d) => (
          <>
            {d.logs.length === 0 ? <EmptyState icon="History" title={filter ? 'No matching changes' : 'No changes recorded yet'} description={filter ? 'Try a different filter, e.g. plans, plan_limits or plan_display.' : 'Edits made in this dashboard appear here.'} /> : (
              <Card>
                <ul className="divide-y divide-line">
                  {d.logs.map((l) => (
                    <li key={l.id} className="px-4 py-3 text-[13px]">
                      <div className="flex flex-wrap items-center gap-2"><Badge>{l.action}</Badge><span className="font-medium">{l.entity}</span>{l.entity_id && <span className="max-w-64 truncate text-xs text-muted">{l.entity_id}</span>}<span className="ml-auto text-xs text-muted">{l.actor_email ?? 'system'} · {when(l.created_at, 'MMM d, yyyy HH:mm:ss')}</span></div>
                      <details className="mt-1.5"><summary className="cursor-pointer text-xs text-muted hover:text-fg">Show values</summary>
                        <div className="mt-2 grid gap-2 md:grid-cols-2"><pre className="max-h-48 overflow-auto rounded-lg bg-subtle p-2.5 text-[11px]"><b>Before</b>{'\n'}{show(l.previous_value)}</pre><pre className="max-h-48 overflow-auto rounded-lg bg-subtle p-2.5 text-[11px]"><b>After</b>{'\n'}{show(l.new_value)}</pre></div>
                      </details>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            <div className="mt-3 flex items-center justify-between text-xs text-muted"><span>{d.total === 0 ? '' : `${offset + 1}–${Math.min(offset + 50, d.total)} of ${d.total}`}</span><div className="flex gap-2"><Button size="xs" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>Newer</Button><Button size="xs" disabled={offset + 50 >= d.total} onClick={() => setOffset(offset + 50)}>Older</Button></div></div>
          </>
        )}
      </Loadable>
    </div>
  )
}

interface UserRow { id: string; email: string | null; name: string | null; joinedAt: string; plan: string; status: string; interval: string | null; periodEnd: string | null; credits: number; storageUsed: number; role: string }

/** Read-only: account, plan and usage at a glance. */
export function UsersSection() {
  const [page, setPage] = useState(0)
  const [term, setTerm] = useState('')
  const search = useDebounced(term.trim())
  const q = useApiData<{ users: UserRow[]; total: number; pageSize: number }>(`/api/owner/users?page=${page}${search ? `&q=${encodeURIComponent(search)}` : ''}`)
  return (
    <div>
      <SectionHeader
        readOnly
        title="Users"
        description="Account, plan and usage at a glance. No passwords, tokens or payment details are shown."
        actions={<><Refreshing on={q.loading && !!q.data} /><Input aria-label="Search by email" className="w-56" placeholder="Search email…" value={term} onChange={(e) => { setTerm(e.target.value); setPage(0) }} /><Button size="sm" icon="RefreshCw" onClick={q.reload}>Refresh</Button></>}
      />
      <Loadable q={q}>
        {(d) => (
          <>
            <Card className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-[13px]">
                <caption className="sr-only">Users, their plan, credits and storage</caption>
                <thead className="border-b border-line bg-subtle/50 text-xs text-muted"><tr><th scope="col" className="px-4 py-2.5 font-medium">User</th><th scope="col" className="px-3 py-2.5 font-medium">Plan</th><th scope="col" className="px-3 py-2.5 font-medium">Subscription</th><th scope="col" className="px-3 py-2.5 font-medium">Credits</th><th scope="col" className="px-3 py-2.5 font-medium">Storage</th><th scope="col" className="px-3 py-2.5 font-medium">Joined</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {d.users.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-muted">{search ? 'No users match that search.' : 'No users yet.'}</td></tr>}
                  {d.users.map((u) => (
                    <tr key={u.id}>
                      <td className="px-4 py-3"><div className="font-medium">{u.email ?? '—'}{u.role !== 'user' && <Badge className="ml-2">{u.role}</Badge>}</div>{u.name && <div className="text-xs text-muted">{u.name}</div>}</td>
                      <td className="px-3 py-3">{u.plan}</td>
                      <td className="px-3 py-3 text-muted">{u.status === 'none' ? '—' : `${u.status}${u.interval ? ` · ${u.interval}` : ''}${u.periodEnd ? ` · to ${when(u.periodEnd, 'MMM d, yyyy')}` : ''}`}</td>
                      <td className="px-3 py-3 tabular-nums">{u.credits}</td>
                      <td className="px-3 py-3">{formatBytes(u.storageUsed)}</td>
                      <td className="px-3 py-3 text-muted">{when(u.joinedAt, 'MMM d, yyyy')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            <div className="mt-3 flex items-center justify-between text-xs text-muted"><span>{d.total} user{d.total === 1 ? '' : 's'}</span><div className="flex gap-2"><Button size="xs" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button><Button size="xs" disabled={(page + 1) * d.pageSize >= d.total} onClick={() => setPage(page + 1)}>Next</Button></div></div>
          </>
        )}
      </Loadable>
    </div>
  )
}

interface WebhookRow { id: string; provider: string; event_id: string; event_type: string | null; status: string; error: string | null; attempts: number; received_at: string; processed_at: string | null }

/** Read-only: webhook deliveries from the payment provider. */
export function WebhooksSection() {
  const q = useApiData<{ events: WebhookRow[] }>('/api/owner/webhooks')
  return (
    <div>
      <SectionHeader readOnly title="Payment events" description="Webhook deliveries from the payment provider. Each event id is processed once; retries are recognised and ignored." actions={<><Refreshing on={q.loading && !!q.data} /><Button size="sm" icon="RefreshCw" onClick={q.reload}>Refresh</Button></>} />
      <Loadable q={q}>
        {(d) =>
          d.events.length === 0 ? <EmptyState icon="Webhook" title="No payment events yet" description="Once billing is connected, verified events from your provider show up here." /> : (
            <Card className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-[13px]">
                <caption className="sr-only">Recent payment provider events</caption>
                <thead className="border-b border-line bg-subtle/50 text-xs text-muted"><tr><th scope="col" className="px-4 py-2.5 font-medium">Received</th><th scope="col" className="px-3 py-2.5 font-medium">Provider</th><th scope="col" className="px-3 py-2.5 font-medium">Event</th><th scope="col" className="px-3 py-2.5 font-medium">Status</th><th scope="col" className="px-3 py-2.5 font-medium">Tries</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {d.events.map((e) => (
                    <tr key={e.id}>
                      <td className="px-4 py-2.5 whitespace-nowrap text-muted">{when(e.received_at, 'MMM d, HH:mm:ss')}</td>
                      <td className="px-3 py-2.5">{e.provider}</td>
                      <td className="px-3 py-2.5"><div>{e.event_type ?? '—'}</div><div className="max-w-56 truncate text-xs text-muted">{e.event_id}</div></td>
                      <td className="px-3 py-2.5"><Badge color={e.status === 'processed' ? '#34a853' : e.status === 'failed' ? '#ea4335' : undefined}>{e.status}</Badge>{e.error && <div className="mt-0.5 max-w-56 truncate text-xs text-danger">{e.error}</div>}</td>
                      <td className="px-3 py-2.5 tabular-nums">{e.attempts}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )
        }
      </Loadable>
    </div>
  )
}
