import { useCallback, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Page } from '#/components/layout/Page'
import { Button } from '#/components/ui/Button'
import { EmptyState, PageHeader, Tabs } from '#/components/ui/misc'
import { useAuthStore } from '#/genius/auth/authStore'
import { ApiFailure } from '#/lib/api'
import { Loadable, useApiData } from '#/lib/useApiData'
import { AiHealthSection } from './owner/AiHealthSection'
import { ConfigSection } from './owner/ConfigSection'
import { CostsSection } from './owner/CostsSection'
import type { SectionId } from './owner/draft'
import { FreeCreditsSection } from './owner/FreeCreditsSection'
import { LeaveGuard } from './owner/LeaveGuard'
import { LimitsSection } from './owner/LimitsSection'
import { MatrixSection } from './owner/MatrixSection'
import { OwnerDraftProvider, useOwner } from './owner/OwnerDraft'
import { PlansSection } from './owner/PlansSection'
import { PricingSection } from './owner/PricingSection'
import { AuditSection, UsersSection, WebhooksSection } from './owner/ReadSections'
import { GlobalSaveBar } from './owner/SaveBar'
import type { OwnerConfig } from './owner/shared'

type Tab = 'plans' | 'features' | 'limits' | 'costs' | 'free' | 'pricing' | 'users' | 'audit' | 'webhooks' | 'ai' | 'config'
const TABS: { id: Tab; label: string; icon: string; section?: SectionId }[] = [
  { id: 'plans', label: 'Plans', icon: 'Layers', section: 'plans' },
  { id: 'features', label: 'Feature matrix', icon: 'ToggleLeft', section: 'matrix' },
  { id: 'limits', label: 'Limits', icon: 'Gauge', section: 'limits' },
  { id: 'costs', label: 'AI costs', icon: 'Coins', section: 'costs' },
  { id: 'free', label: 'Free credits', icon: 'Gift', section: 'free' },
  { id: 'pricing', label: 'Pricing page', icon: 'Receipt', section: 'pricing' },
  { id: 'users', label: 'Users', icon: 'Users' },
  { id: 'audit', label: 'Audit log', icon: 'History' },
  { id: 'webhooks', label: 'Payment events', icon: 'Webhook' },
  { id: 'ai', label: 'AI pipeline', icon: 'Activity' },
  { id: 'config', label: 'Configuration', icon: 'SlidersHorizontal' },
]

function Console() {
  const o = useOwner()
  const [tab, setTab] = useState<Tab>('plans')
  const tabs = TABS.map((t) => ({ id: t.id, label: t.label, icon: t.icon, count: t.section && o.counts[t.section] > 0 ? o.counts[t.section] : undefined }))
  return (
    <div className="space-y-5">
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      <div role="tabpanel" aria-label={TABS.find((t) => t.id === tab)?.label}>
        {tab === 'plans' && <PlansSection />}
        {tab === 'features' && <MatrixSection />}
        {tab === 'limits' && <LimitsSection />}
        {tab === 'costs' && <CostsSection />}
        {tab === 'free' && <FreeCreditsSection />}
        {tab === 'pricing' && <PricingSection goto={setTab} />}
        {tab === 'users' && <UsersSection />}
        {tab === 'audit' && <AuditSection />}
        {tab === 'webhooks' && <WebhooksSection />}
        {tab === 'ai' && <AiHealthSection />}
        {tab === 'config' && <ConfigSection />}
      </div>
      <GlobalSaveBar />
      <LeaveGuard />
    </div>
  )
}

/** Owner console. The server checks the owner role on every call; this page only decides what to draw. */
export function OwnerPage() {
  const status = useAuthStore((s) => s.status)
  const q = useApiData<OwnerConfig & { ok: true }>('/api/owner/config')
  const { setData } = q
  const setCfg = useCallback((c: OwnerConfig) => setData(() => c as OwnerConfig & { ok: true }), [setData])

  if (q.error instanceof ApiFailure && (q.error.status === 403 || q.error.code === 'forbidden')) {
    return (
      <Page title="Owner">
        <div className="mx-auto max-w-md pt-10"><EmptyState icon="Lock" title="403: owners only" description="This area is only for the owner of Zedue. If you should have access, ask the owner to add you." action={<Link to="/genius"><Button variant="primary">Back to Studio</Button></Link>} /></div>
      </Page>
    )
  }
  if (status === 'signedOut') {
    return (
      <Page title="Owner">
        <div className="mx-auto max-w-md pt-10"><EmptyState icon="Lock" title="Sign in to continue" description="The owner console needs you to be signed in." action={<Link to="/login"><Button variant="primary">Sign in</Button></Link>} /></div>
      </Page>
    )
  }

  return (
    <Page title="Owner" wide>
      <PageHeader title="Owner dashboard" icon="ShieldCheck" description="Plans, features, credits and pricing. Edit anything, then save or publish it all from the bar at the bottom. Every change is written to the audit log." />
      <Loadable q={q} label="The owner dashboard needs sign-in, which is not connected yet.">
        {(cfg) => (
          <OwnerDraftProvider cfg={cfg} setCfg={setCfg}>
            <Console />
          </OwnerDraftProvider>
        )}
      </Loadable>
    </Page>
  )
}
