import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CostsSection } from '#/pages/owner/CostsSection'
import { FeatureListEditor } from '#/pages/owner/FeatureListEditor'
import { FreeCreditsSection } from '#/pages/owner/FreeCreditsSection'
import { LimitsSection } from '#/pages/owner/LimitsSection'
import { MatrixSection } from '#/pages/owner/MatrixSection'
import { OwnerDraftProvider } from '#/pages/owner/OwnerDraft'
import { PlansSection } from '#/pages/owner/PlansSection'
import { PricingSection } from '#/pages/owner/PricingSection'
import { GlobalSaveBar } from '#/pages/owner/SaveBar'
import type { OwnerConfig } from '#/pages/owner/shared'
import { OwnerCheck, OwnerSelect } from '#/pages/owner/ui'

const GIB = 1024 ** 3
const cfg: OwnerConfig = {
  plans: [
    { id: 'p1', slug: 'free', display_name: 'Free Forever', description: '', is_active: true, is_free: true, is_enterprise: false, show_on_pricing: true, subscribable: false, monthly_price_cents: 0, annual_price_cents: 0, currency: 'usd', monthly_credits: 0, credits_roll_over: false, storage_bytes: GIB, provider_plan_id_monthly: null, provider_plan_id_yearly: null, enterprise_info: '', sort_order: 1 },
    { id: 'p2', slug: 'plus', display_name: 'Plus', description: 'More', is_active: true, is_free: false, is_enterprise: false, show_on_pricing: true, subscribable: true, monthly_price_cents: 700, annual_price_cents: 5988, currency: 'usd', monthly_credits: 1000, credits_roll_over: true, storage_bytes: 10 * GIB, provider_plan_id_monthly: 'plan_m', provider_plan_id_yearly: 'plan_y', enterprise_info: '', sort_order: 2 },
  ],
  features: [{ key: 'studio_ai', label: 'Studio AI', description: 'Builds CRMs', category: 'ai', supports_limit: true, sort_order: 1 }],
  planFeatures: [{ plan_id: 'p2', feature_key: 'studio_ai', mode: 'limited', limit_value: 10 }],
  planLimits: [{ plan_id: 'p2', limit_key: 'daily_ai_operations', value: 300 }],
  costs: [{ action_key: 'generation', label: 'AI generation', description: '', feature_key: 'studio_ai', credits: 3, is_active: true }],
  freeSettings: { enabled: true, recurring_enabled: true, credits_per_grant: 5, interval_hours: 24, duration_days: 3, expire_unused: false, expiry_hours: 72 },
  pricingPage: { headline: 'Pricing', subheadline: 'Pick one', monthly_label: 'Monthly', yearly_label: 'Yearly', yearly_note: 'Billed yearly', footer_note: '', recommended_plan_id: 'p2', published_at: null },
  planDisplay: [{ plan_id: 'p1', subtitle: '', description: '', price_display_text: null, billing_note: '', badge_text: '', cta_text: 'Start free', visible: true, highlighted: false, custom_info: '', features: [{ icon: 'Sparkles', label: '{free_credits} free credits', highlight: true }, { icon: 'Check', label: 'Private storage', highlight: false }] }, { plan_id: 'p2', subtitle: '', description: '', price_display_text: null, billing_note: '', badge_text: 'Most popular', cta_text: 'Choose Plus', visible: true, highlighted: false, custom_info: '', features: [{ icon: 'Sparkles', label: '{credits} credits', highlight: true }, { icon: 'Check', label: 'Geni', highlight: false }] }],
  pricingStatus: { publishedAt: null, unpublished: true },
}

const inProvider = (node: React.ReactNode) => renderToStaticMarkup(<OwnerDraftProvider cfg={cfg} setCfg={() => {}}>{node}</OwnerDraftProvider>)

describe('owner console markup', () => {
  const sections: [string, React.ReactNode][] = [
    ['Plans', <PlansSection />],
    ['Feature matrix', <MatrixSection />],
    ['Limits', <LimitsSection />],
    ['AI costs', <CostsSection />],
    ['Free credits', <FreeCreditsSection />],
    ['Pricing page', <PricingSection goto={() => {}} />],
  ]

  it.each(sections)('%s has its own Save and Discard, and no native select or checkbox controls', (_name, node) => {
    const html = inProvider(node)
    expect(html).toMatch(/>(Save|Save draft)</)
    expect(html).toContain('>Discard<')
    expect(html).not.toMatch(/<select\b/)
    expect(html).not.toMatch(/type="checkbox"/)
  })

  it('the pricing section also has Publish and shows the editable feature rows', () => {
    const html = inProvider(<PricingSection goto={() => {}} />)
    expect(html).toContain('>Publish<')
    expect(html).toContain('Text of feature 1')
    expect(html).toContain('Move feature 1 down')
    expect(html).toContain('Drag to reorder feature 2')
    expect(html).toContain('Highlight feature 1')
  })

  it('the global bar offers Save all and Publish and reports the saved state', () => {
    const html = inProvider(<GlobalSaveBar />)
    expect(html).toContain('Save all')
    expect(html).toContain('Save &amp; publish')
    expect(html).toContain('All changes saved')
    expect(html).toContain('not published yet')
  })

  it('every plan shows prices, credits, storage and provider plan ids as editable fields', () => {
    const html = inProvider(<PlansSection />)
    for (const label of ['Monthly price of Plus', 'Yearly price of Plus', 'Monthly credits of Plus', 'Storage of Plus', 'Monthly provider plan id of Plus', 'Yearly provider plan id of Plus']) expect(html).toContain(label)
    expect(html).toContain('value="plan_m"')
  })

  it('read-only tabs are marked read-only', async () => {
    const { AuditSection, UsersSection, WebhooksSection } = await import('#/pages/owner/ReadSections')
    for (const node of [<AuditSection />, <UsersSection />, <WebhooksSection />]) {
      const html = renderToStaticMarkup(node)
      expect(html).toContain('Read-only')
      expect(html).not.toContain('>Save<')
    }
  })
})

describe('owner controls', () => {
  it('OwnerSelect is a combobox button, OwnerCheck a checkbox button', () => {
    const sel = renderToStaticMarkup(<OwnerSelect aria-label="Mode" value="a" onChange={() => {}} options={[{ value: 'a', label: 'Alpha', text: 'Alpha' }, { value: 'b', label: 'Beta', text: 'Beta' }]} />)
    expect(sel).toContain('role="combobox"')
    expect(sel).toContain('aria-label="Mode: Alpha"')
    expect(sel).not.toContain('<select')
    const chk = renderToStaticMarkup(<OwnerCheck checked onChange={() => {}} label="Roll over" />)
    expect(chk).toContain('role="checkbox"')
    expect(chk).toContain('aria-checked="true"')
    expect(chk).not.toContain('<input')
  })

  it('FeatureListEditor shows the empty state, and one labelled row per feature with move / delete / duplicate controls', () => {
    const empty = renderToStaticMarkup(<FeatureListEditor rows={[]} onChange={() => {}} tokens={[]} resolve={(l) => l} />)
    expect(empty).toContain('No feature rows yet')
    const two = renderToStaticMarkup(<FeatureListEditor rows={[{ uid: 'a', icon: 'Check', label: 'One', highlight: false }, { uid: 'b', icon: 'Zap', label: '{credits} two', highlight: true }]} onChange={() => {}} tokens={[{ token: 'credits', label: 'x' }]} resolve={() => '1,000 two'} />)
    expect(two).toContain('Delete feature 2')
    expect(two).toContain('Duplicate feature 1')
    expect(two).toContain('Shows as:')
    expect(two).toContain('1,000 two')
    expect(two).toContain('{credits}')
  })
})
