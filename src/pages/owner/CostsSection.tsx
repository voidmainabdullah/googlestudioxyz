import { Input, Switch } from '#/components/ui/controls'
import { Badge, Card, EmptyState } from '#/components/ui/misc'
import type { CostForm } from './draft'
import { useOwner } from './OwnerDraft'
import { SectionActions } from './SaveBar'
import { SectionHeader } from './shared'
import { NumField, ProblemList } from './ui'

/** What each AI action costs in credits. This table is the only place costs live; the credit reservation reads it on every request. */
export function CostsSection() {
  const o = useOwner()
  const keys = Object.keys(o.draft.costs)
  const patch = (k: string, p: Partial<CostForm>) => o.update((d) => ({ ...d, costs: { ...d.costs, [k]: { ...d.costs[k]!, ...p } } }))
  return (
    <div>
      <SectionHeader title="AI action costs" description="Credits charged per successful action. Credits are reserved first and only charged when the action succeeds. A saved cost applies to the next action." actions={<SectionActions section="costs" />} />
      {keys.length === 0 ? (
        <EmptyState icon="Coins" title="No AI actions configured" description="Run the database migrations (docs/SETUP.md) to seed the default actions." />
      ) : (
        <Card>
          <ul className="divide-y divide-line">
            {keys.map((k) => {
              const r = o.draft.costs[k]!
              const change = o.changes.find((c) => c.id === `costs:${k}`)
              return (
                <li key={k} className="px-4 py-3 text-[13px]">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="min-w-48 flex-1">
                      <Input aria-label={`Name of ${k}`} value={r.label} maxLength={80} onChange={(e) => patch(k, { label: e.target.value })} />
                      <div className="mt-1 text-xs text-muted"><code>{k}</code>{r.featureKey ? <> · feature: <code>{r.featureKey}</code></> : ''}</div>
                    </div>
                    <label className="flex items-center gap-2 text-xs text-muted">Credits<NumField className="w-24" aria-label={`Credits for ${k}`} value={r.credits} max={100000} onChange={(v) => patch(k, { credits: v ?? 0 })} /></label>
                    <Switch checked={r.isActive} onChange={(v) => patch(k, { isActive: v })} label={`${r.label || k} active`} />
                    <span className="w-16 text-xs text-muted">{r.isActive ? 'Active' : 'Off'}</span>
                    {change && <Badge color="#4f46e5">Unsaved</Badge>}
                  </div>
                  <ProblemList problems={change?.problems ?? []} />
                </li>
              )
            })}
          </ul>
        </Card>
      )}
    </div>
  )
}
