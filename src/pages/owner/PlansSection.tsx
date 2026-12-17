import { useState } from 'react'
import { Button } from '#/components/ui/Button'
import { Modal } from '#/components/ui/Modal'
import { Field, Input, Switch, Textarea } from '#/components/ui/controls'
import { Badge, Card, EmptyState, Notice } from '#/components/ui/misc'
import { errorMessage } from '#/lib/api'
import { formatMoney, yearlyEquivalentCents, yearlySavingPercent } from '#/lib/pricingDisplay'
import { toast } from '#/utils/toast'
import { parseGiB, parseMoney, planBody, planProblems, type PlanForm } from './draft'
import { useOwner } from './OwnerDraft'
import { SectionActions } from './SaveBar'
import { ownerPut, SectionHeader } from './shared'
import { NumField, OwnerCheck, ProblemList } from './ui'

const emptyPlan = (): PlanForm => ({ id: '', slug: '', displayName: '', description: '', isActive: true, isEnterprise: false, showOnPricing: true, subscribable: true, isFree: false, monthly: '', annual: '', currency: 'usd', credits: 0, rollOver: false, storageGb: '1', providerMonthly: '', providerYearly: '', enterpriseInfo: '', sortOrder: 100 })

function PlanCard({ id }: { id: string }) {
  const o = useOwner()
  const f = o.draft.plans[id]!
  const dirty = o.changes.find((c) => c.id === `plans:${id}`)
  const set = (p: Partial<PlanForm>) => o.update((d) => ({ ...d, plans: { ...d.plans, [id]: { ...d.plans[id]!, ...p } } }))
  const m = parseMoney(f.monthly)
  const a = parseMoney(f.annual)
  const saving = typeof m === 'number' && typeof a === 'number' ? yearlySavingPercent(m, a) : 0
  const lockPrice = f.isFree
  const storage = parseGiB(f.storageGb)
  const cur = f.currency || 'usd'
  const name = f.displayName || f.slug

  return (
    <Card className={`overflow-hidden ${dirty ? 'ring-1 ring-primary/50' : ''}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-subtle/50 px-4 py-3">
        <h3 className="text-[15px] font-semibold">{name}</h3>
        <code className="rounded bg-subtle px-1.5 py-0.5 text-[11px] text-muted">{f.slug}</code>
        {f.isFree && <Badge>Free plan</Badge>}
        {f.isEnterprise && <Badge>Enterprise</Badge>}
        {!f.isActive && <Badge color="#ea4335">Disabled</Badge>}
        {dirty && <Badge color="#4f46e5">Unsaved</Badge>}
        <div className="ml-auto flex flex-wrap items-center gap-x-5 gap-y-2">
          <Switch checked={f.isActive} onChange={(v) => set({ isActive: v })} label="Enabled" disabled={f.isFree} />
          <Switch checked={f.showOnPricing} onChange={(v) => set({ showOnPricing: v })} label="Show on pricing page" />
          <Switch checked={f.subscribable} onChange={(v) => set({ subscribable: v })} label="Available to buy" disabled={f.isFree} />
        </div>
      </div>

      <div className="space-y-4 p-4">
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_7rem]">
          <Field label="Display name" required><Input aria-label={`Display name of ${name}`} value={f.displayName} maxLength={80} onChange={(e) => set({ displayName: e.target.value })} /></Field>
          <Field label="Description"><Input aria-label={`Description of ${name}`} value={f.description} maxLength={500} onChange={(e) => set({ description: e.target.value })} /></Field>
          <Field label="Page order" hint="Lowest first"><NumField aria-label={`Order of ${name}`} value={f.sortOrder} max={100000} onChange={(v) => set({ sortOrder: v ?? 0 })} /></Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <Field label="Monthly price" hint={lockPrice ? 'The free plan always costs nothing.' : f.isEnterprise ? 'Empty = custom pricing' : 'e.g. 7 or 7.50'}>
            <Input aria-label={`Monthly price of ${name}`} inputMode="decimal" value={lockPrice ? '0' : f.monthly} disabled={lockPrice} placeholder={f.isEnterprise ? 'Custom' : '0'} onChange={(e) => set({ monthly: e.target.value })} />
          </Field>
          <Field label="Yearly price" hint={saving > 0 ? `One payment a year · saves ${saving}%` : typeof a === 'number' && a > 0 ? `${formatMoney(yearlyEquivalentCents(a), cur)}/month equivalent` : 'The full amount charged once a year'}>
            <Input aria-label={`Yearly price of ${name}`} inputMode="decimal" value={lockPrice ? '0' : f.annual} disabled={lockPrice} placeholder={f.isEnterprise ? 'Custom' : '0'} onChange={(e) => set({ annual: e.target.value })} />
          </Field>
          <Field label="Currency" hint="3 letters"><Input aria-label={`Currency of ${name}`} value={f.currency} maxLength={3} onChange={(e) => set({ currency: e.target.value.toLowerCase() })} /></Field>
          <Field label="Monthly credits" hint="0, or 100–10,000 in steps of 100"><NumField aria-label={`Monthly credits of ${name}`} value={f.credits} max={10000} onChange={(v) => set({ credits: v ?? 0 })} /></Field>
          <Field label="Storage (GiB)" hint={storage === undefined ? 'Enter a number' : `${storage.toLocaleString('en-US')} bytes`}><Input aria-label={`Storage of ${name}`} inputMode="decimal" value={f.storageGb} onChange={(e) => set({ storageGb: e.target.value })} /></Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Provider plan id (monthly)" hint={f.isFree ? 'Not used for the free plan.' : 'From your payment provider, e.g. a Whop plan_… id.'}><Input aria-label={`Monthly provider plan id of ${name}`} value={f.providerMonthly} disabled={f.isFree} placeholder="plan_…" onChange={(e) => set({ providerMonthly: e.target.value })} /></Field>
          <Field label="Provider plan id (yearly)"><Input aria-label={`Yearly provider plan id of ${name}`} value={f.providerYearly} disabled={f.isFree} placeholder="plan_…" onChange={(e) => set({ providerYearly: e.target.value })} /></Field>
        </div>

        {f.isEnterprise && <Field label="Enterprise info" hint="Shown on the card. An email address or link alone becomes the contact button."><Textarea aria-label={`Enterprise info of ${name}`} value={f.enterpriseInfo} maxLength={600} onChange={(e) => set({ enterpriseInfo: e.target.value })} /></Field>}

        <OwnerCheck checked={f.rollOver} onChange={(v) => set({ rollOver: v })} label="Unused monthly credits roll over" hint="Otherwise unused credits are replaced by the next month’s allowance." />
        <ProblemList problems={dirty?.problems ?? []} />
      </div>
    </Card>
  )
}

function NewPlanModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const o = useOwner()
  const [f, setF] = useState<PlanForm>(emptyPlan)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const set = (p: Partial<PlanForm>) => setF((x) => ({ ...x, ...p }))

  async function create() {
    const problems = planProblems(f, Object.values(o.draft.plans))
    if (problems.length) return setError(problems.join(' '))
    setBusy(true)
    setError(undefined)
    try {
      const { id: _id, ...body } = planBody(f)
      await ownerPut('plans', body)
      toast.success('Plan created', 'It starts with every feature switched off. Set its features and limits, then publish the pricing page.')
      setF(emptyPlan())
      onClose()
      await o.refresh()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="New plan" description="Creates the plan right away (this does not wait for Save all). Everything else about it is edited like the other plans." footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void create()}>{busy ? 'Creating…' : 'Create plan'}</Button></>}>
      <div className="space-y-3">
        {error && <div role="alert"><Notice tone="danger">{error}</Notice></div>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Display name" required><Input value={f.displayName} maxLength={80} onChange={(e) => set({ displayName: e.target.value })} /></Field>
          <Field label="Plan id" hint="Lowercase letters, numbers, dashes. Cannot be changed later." required><Input value={f.slug} onChange={(e) => set({ slug: e.target.value.toLowerCase() })} /></Field>
          <Field label="Monthly price"><Input inputMode="decimal" value={f.monthly} onChange={(e) => set({ monthly: e.target.value })} placeholder="0" /></Field>
          <Field label="Yearly price"><Input inputMode="decimal" value={f.annual} onChange={(e) => set({ annual: e.target.value })} placeholder="0" /></Field>
          <Field label="Monthly credits" hint="0, or 100–10,000 in steps of 100"><NumField aria-label="Monthly credits" value={f.credits} max={10000} onChange={(v) => set({ credits: v ?? 0 })} /></Field>
          <Field label="Storage (GiB)"><Input inputMode="decimal" value={f.storageGb} onChange={(e) => set({ storageGb: e.target.value })} /></Field>
        </div>
        <OwnerCheck checked={f.isEnterprise} onChange={(v) => set({ isEnterprise: v, subscribable: !v })} label="Enterprise plan (custom pricing, contact button)" />
      </div>
    </Modal>
  )
}

export function PlansSection() {
  const o = useOwner()
  const [adding, setAdding] = useState(false)
  const ids = Object.keys(o.draft.plans)
  return (
    <div>
      <SectionHeader
        title="Plans"
        description="Prices, monthly credits, storage and availability. Saved changes apply to everyone straight away: the pricing page, billing page, credit grants and storage limits all read these values."
        actions={<><Button icon="Plus" onClick={() => setAdding(true)}>New plan</Button><SectionActions section="plans" /></>}
      />
      {ids.length === 0 ? (
        <EmptyState icon="Layers" title="No plans yet" description="Create the first plan, or run the database migrations (docs/SETUP.md) to seed the defaults." action={<Button variant="primary" icon="Plus" onClick={() => setAdding(true)}>New plan</Button>} />
      ) : (
        <div className="grid gap-4 2xl:grid-cols-2">{ids.map((id) => <PlanCard key={id} id={id} />)}</div>
      )}
      <NewPlanModal open={adding} onClose={() => setAdding(false)} />
      <p className="mt-3 text-xs text-muted">Credits per plan are granted when a verified payment arrives. Existing credit balances are never changed by editing a plan.</p>
    </div>
  )
}