import { useMemo, useState } from 'react'
import { PricingGrid } from '#/components/pricing/PricingCards'
import { Button } from '#/components/ui/Button'
import { Field, Input, Switch, Textarea } from '#/components/ui/controls'
import { Badge, Card, EmptyState, Tabs } from '#/components/ui/misc'
import { PRICING_TOKENS, resolveFeatureLabel } from '#/lib/pricingConfig'
import { formatMoney } from '#/lib/pricingDisplay'
import { formatBytes } from '#/lib/storageQuota'
import { type DisplayForm, type PageForm, parseGiB, parseMoney, planFactsFromDraft, previewSnapshot } from './draft'
import { FeatureListEditor } from './FeatureListEditor'
import { useOwner } from './OwnerDraft'
import { SectionActions } from './SaveBar'
import { SectionHeader } from './shared'
import { OwnerSelect, ProblemList } from './ui'

/** Pricing page: page text + per-plan card text and feature rows (a draft until Publish) next to a live preview. */
export function PricingSection({ goto }: { goto: (tab: 'plans' | 'limits') => void }) {
  const o = useOwner()
  const plans = o.cfg.plans
  const [planId, setPlanId] = useState(plans[0]?.id ?? '')
  const page = o.draft.page
  const plan = o.draft.plans[planId] ?? o.draft.plans[plans[0]?.id ?? '']
  const id = plan?.id ?? ''
  const d = o.draft.display[id]
  const snapshot = useMemo(() => previewSnapshot(o.draft), [o.draft])
  const facts = useMemo(() => planFactsFromDraft(o.draft, id), [o.draft, id])
  const tokens = useMemo(() => [...PRICING_TOKENS, ...Object.keys(facts.limits).map((k) => ({ token: k, label: `Limit “${k}” of this plan` }))], [facts])
  const pageProblems = o.changes.find((c) => c.id === 'pricing:page')?.problems ?? []
  const cardChange = o.changes.find((c) => c.id === `pricing:${id}`)
  const dirtyPlans = new Set(o.changes.filter((c) => c.section === 'pricing' && c.id !== 'pricing:page').map((c) => c.id.slice('pricing:'.length)))

  const editPage = (p: Partial<PageForm>) => o.update((x) => ({ ...x, page: { ...x.page, ...p } }))
  const edit = (p: Partial<DisplayForm>) => o.update((x) => ({ ...x, display: { ...x.display, [id]: { ...x.display[id]!, ...p } } }))

  const status = o.publishedAt ? `Last published ${new Date(o.publishedAt).toLocaleString()}.` : 'Not published yet: visitors currently see the saved draft.'
  const m = plan ? parseMoney(plan.monthly) : null
  const a = plan ? parseMoney(plan.annual) : null

  return (
    <div>
      <SectionHeader
        title="Pricing page"
        description="Everything on the public /pricing page comes from here. Prices, credits, storage and limits are always live from Plans and Limits; the wording below is a draft until you press Publish."
        actions={<SectionActions section="pricing" publish />}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-muted" aria-live="polite">
        <span>{status}</span>
        {o.counts.pricing > 0 && <Badge color="#4f46e5">Unsaved edits</Badge>}
        {o.counts.pricing === 0 && o.unpublished && <Badge color="#0ea5e9">Saved, not published</Badge>}
        {o.counts.pricing === 0 && !o.unpublished && o.publishedAt && <Badge color="#34a853">Live</Badge>}
      </div>

      {plans.length === 0 || !plan || !d ? (
        <EmptyState icon="Receipt" title="Create a plan first" description="The pricing page shows your plans." action={<Button onClick={() => goto('plans')}>Go to Plans</Button>} />
      ) : (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,34rem)_minmax(0,1fr)]">
          <div className="space-y-5">
            <Card className="space-y-3 p-4">
              <h3 className="text-[13px] font-semibold">Page text</h3>
              <Field label="Headline" required><Input aria-label="Headline" value={page.headline} onChange={(e) => editPage({ headline: e.target.value })} maxLength={120} /></Field>
              <Field label="Subheadline"><Textarea aria-label="Subheadline" value={page.subheadline} onChange={(e) => editPage({ subheadline: e.target.value })} maxLength={300} className="min-h-16" /></Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Monthly toggle label"><Input aria-label="Monthly toggle label" value={page.monthlyLabel} onChange={(e) => editPage({ monthlyLabel: e.target.value })} maxLength={30} /></Field>
                <Field label="Yearly toggle label"><Input aria-label="Yearly toggle label" value={page.yearlyLabel} onChange={(e) => editPage({ yearlyLabel: e.target.value })} maxLength={30} /></Field>
              </div>
              <Field label="Yearly billing note" hint="Shown under the toggle when yearly is selected."><Input aria-label="Yearly billing note" value={page.yearlyNote} onChange={(e) => editPage({ yearlyNote: e.target.value })} maxLength={60} /></Field>
              <Field label="Recommended plan" hint="Gets the highlighted dark card.">
                <OwnerSelect aria-label="Recommended plan" value={page.recommendedPlanId} onChange={(v) => editPage({ recommendedPlanId: v })} options={[{ value: '', label: 'None', text: 'None' }, ...plans.map((p) => ({ value: p.id, label: o.draft.plans[p.id]?.displayName ?? p.display_name, text: o.draft.plans[p.id]?.displayName ?? p.display_name }))]} />
              </Field>
              <Field label="Footer note"><Textarea aria-label="Footer note" value={page.footerNote} onChange={(e) => editPage({ footerNote: e.target.value })} maxLength={400} className="min-h-16" /></Field>
              <ProblemList problems={pageProblems} />
            </Card>

            <Card className="space-y-4 p-4">
              <Tabs tabs={plans.map((p) => ({ id: p.id, label: `${o.draft.plans[p.id]?.displayName ?? p.display_name}${dirtyPlans.has(p.id) ? ' •' : ''}` }))} value={id} onChange={setPlanId} />

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-subtle px-3 py-2 text-[13px]">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span><span className="text-muted">Monthly </span><strong>{typeof m === 'number' ? formatMoney(m, plan.currency) : 'Custom'}</strong></span>
                  <span><span className="text-muted">Yearly </span><strong>{typeof a === 'number' ? formatMoney(a, plan.currency) : 'Custom'}</strong></span>
                  <span><span className="text-muted">Credits </span><strong>{plan.credits.toLocaleString('en-US')}</strong></span>
                  <span><span className="text-muted">Storage </span><strong>{formatBytes(parseGiB(plan.storageGb) ?? 0)}</strong></span>
                </div>
                <div className="flex gap-1.5"><Button size="xs" onClick={() => goto('plans')}>Edit in Plans</Button><Button size="xs" onClick={() => goto('limits')}>Edit limits</Button></div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <Field label="Subtitle"><Input aria-label="Subtitle" value={d.subtitle} onChange={(e) => edit({ subtitle: e.target.value })} maxLength={160} /></Field>
                <Field label="Badge" hint="e.g. Most popular"><Input aria-label="Badge" value={d.badge} onChange={(e) => edit({ badge: e.target.value })} maxLength={40} /></Field>
              </div>
              <Field label="Description"><Textarea aria-label="Description" value={d.description} onChange={(e) => edit({ description: e.target.value })} maxLength={500} className="min-h-16" /></Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Button text"><Input aria-label="Button text" value={d.cta} onChange={(e) => edit({ cta: e.target.value })} maxLength={40} /></Field>
                <Field label="Price text override" hint="Empty = the real price, always up to date."><Input aria-label="Price text override" value={d.priceText} onChange={(e) => edit({ priceText: e.target.value })} maxLength={60} placeholder="Automatic" /></Field>
              </div>
              <Field label="Billing note"><Input aria-label="Billing note" value={d.billingNote} onChange={(e) => edit({ billingNote: e.target.value })} maxLength={160} /></Field>
              {plan.isEnterprise && <Field label="Custom info" hint="Text for the card. An email address or link alone becomes the contact button."><Textarea aria-label="Custom info" value={d.customInfo} onChange={(e) => edit({ customInfo: e.target.value })} maxLength={600} className="min-h-16" /></Field>}
              <div className="flex flex-wrap gap-x-6 gap-y-2"><Switch checked={d.visible} onChange={(v) => edit({ visible: v })} label="Visible on the page" /><Switch checked={d.highlighted} onChange={(v) => edit({ highlighted: v })} label="Highlight card" /></div>

              <div>
                <h3 className="mb-2 text-[13px] font-semibold">Features on this card</h3>
                <FeatureListEditor rows={d.features} onChange={(features) => edit({ features })} tokens={tokens} resolve={(l) => resolveFeatureLabel(l, facts)} />
              </div>
              <ProblemList problems={cardChange?.problems ?? []} />
            </Card>
          </div>

          <div className="min-w-0">
            <div className="sticky top-3">
              <div className="mb-3 flex items-center justify-between"><h3 className="text-[13px] font-semibold">Live preview</h3><span className="text-xs text-muted">Includes your unsaved edits</span></div>
              <div className="rounded-2xl border border-line bg-app p-5">
                <div className="mb-6 text-center"><h3 className="text-2xl font-semibold tracking-tight">{page.headline}</h3>{page.subheadline && <p className="mt-2 text-[13px] text-muted">{page.subheadline}</p>}</div>
                {snapshot.cards.length === 0 ? <p className="py-8 text-center text-[13px] text-muted">No plan is visible. Switch one on to see it here.</p> : <PricingGrid snapshot={snapshot} actionFor={(c) => ({ label: c.ctaText, disabled: true })} />}
                {page.footerNote && <p className="mt-6 text-center text-xs text-muted">{page.footerNote}</p>}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}