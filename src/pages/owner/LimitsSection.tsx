import { useState } from 'react'
import { Button } from '#/components/ui/Button'
import { Field, Input } from '#/components/ui/controls'
import { Card, EmptyState } from '#/components/ui/misc'
import { errorMessage } from '#/lib/api'
import { toast } from '#/utils/toast'
import { cellKey } from './draft'
import { useOwner } from './OwnerDraft'
import { SectionActions } from './SaveBar'
import { ownerPut, SectionHeader } from './shared'
import { NumField } from './ui'

const KNOWN: { key: string; label: string; hint: string; enforced: boolean }[] = [
  { key: 'daily_ai_operations', label: 'AI operations per day', hint: 'Checked when credits are reserved for Genius; resets at midnight UTC. Empty = unlimited.', enforced: true },
  { key: 'workspaces', label: 'Workspaces', hint: 'Workspaces live in the browser, so this is shown to users rather than enforced by the server.', enforced: false },
  { key: 'files', label: 'Cloud files', hint: 'Maximum number of uploaded files. Checked on every upload.', enforced: true },
  { key: 'max_file_bytes', label: 'Largest single file (bytes)', hint: 'Per-upload cap, checked together with the storage quota. 26214400 = 25 MB.', enforced: true },
]

/** Usage limits per plan (empty = unlimited). Storage size and monthly credits are edited under Plans. */
export function LimitsSection() {
  const o = useOwner()
  const plans = o.cfg.plans
  const [extra, setExtra] = useState('')
  const [adding, setAdding] = useState(false)
  const keys = [...new Set([...KNOWN.map((k) => k.key), ...Object.keys(o.draft.limits).map((k) => k.slice(k.indexOf(':') + 1))])]
  const meta = (k: string) => KNOWN.find((x) => x.key === k)
  const dirtyIds = new Set(o.changes.filter((c) => c.section === 'limits').map((c) => c.id))
  const bad = new Set(o.changes.filter((c) => c.section === 'limits' && c.problems.length).map((c) => c.id))
  const valid = /^[a-z][a-z0-9_]{1,48}$/.test(extra) && plans.length > 0 && !keys.includes(extra)

  async function addLimit() {
    setAdding(true)
    try {
      await Promise.all(plans.map((p) => ownerPut('limits', { planId: p.id, limitKey: extra, value: null })))
      setExtra('')
      toast.success('Limit added', 'It is unlimited on every plan until you set a number.')
      await o.refresh()
    } catch (e) {
      toast.error('Could not add the limit', errorMessage(e))
    } finally {
      setAdding(false)
    }
  }

  return (
    <div>
      <SectionHeader title="Limits" description="Quotas per plan. Leave a box empty for unlimited. Saved limits are enforced on the very next request; credits and storage size are set per plan under Plans." actions={<SectionActions section="limits" />} />
      {plans.length === 0 ? (
        <EmptyState icon="Gauge" title="No plans to set limits for" description="Create a plan first." />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-[13px]">
            <caption className="sr-only">Usage limits per plan. Empty means unlimited.</caption>
            <thead className="border-b border-line bg-subtle/50 text-xs text-muted">
              <tr><th scope="col" className="px-4 py-2.5 font-medium">Limit</th>{plans.map((p) => <th scope="col" key={p.id} className="px-3 py-2.5 font-medium">{p.display_name}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line">
              {keys.map((k) => (
                <tr key={k}>
                  <th scope="row" className="px-4 py-3 text-left font-normal align-top"><div className="font-medium">{meta(k)?.label ?? k}</div><div className="max-w-sm text-xs text-muted"><code>{k}</code>{meta(k) ? ` · ${meta(k)!.hint}` : ''}</div></th>
                  {plans.map((p) => {
                    const ck = cellKey(p.id, k)
                    const isDirty = dirtyIds.has(`limits:${ck}`)
                    return (
                      <td key={p.id} className="px-3 py-2.5 align-top">
                        <NumField aria-label={`${meta(k)?.label ?? k} for ${p.display_name}`} className={bad.has(`limits:${ck}`) ? 'border-danger' : isDirty ? 'border-primary' : ''} value={o.draft.limits[ck] ?? null} placeholder="Unlimited" max={1_000_000_000_000} onChange={(v) => o.update((d) => ({ ...d, limits: { ...d.limits, [ck]: v } }))} />
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <div className="mt-4 flex max-w-md items-end gap-2">
        <Field label="Add another limit" hint="Lowercase id, e.g. api_calls_per_day. Code must check it to enforce it." className="flex-1"><Input aria-label="New limit id" value={extra} onChange={(e) => setExtra(e.target.value.toLowerCase())} placeholder="api_calls_per_day" /></Field>
        <Button disabled={!valid || adding} onClick={() => void addLimit()}>{adding ? 'Adding…' : 'Add'}</Button>
      </div>
    </div>
  )
}
