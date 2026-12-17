import { useEffect, useState } from 'react'
import { format } from 'date-fns'
import { Link } from '@tanstack/react-router'
import { Page } from '#/components/layout/Page'
import { PricingGrid } from '#/components/pricing/PricingCards'
import { StorageMeter } from '#/components/account/StorageMeter'
import { Badge, Card, Notice, PageHeader, Spinner } from '#/components/ui/misc'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { missingSupabaseVars, useAuthStore } from '#/genius/auth/authStore'
import { errorMessage } from '#/lib/api'
import { formatBytes } from '#/lib/storageQuota'
import { planAction, startCheckout, usePublicPricing } from '#/lib/pricingClient'
import { useAccountStore } from '#/stores/accountStore'

const STATUS_LABEL: Record<string, string> = { active: 'Active', trialing: 'Trial', pending: 'Waiting for payment', past_due: 'Past due', payment_failed: 'Payment failed', cancelled: 'Cancelled', expired: 'Expired' }

/** Current plan, how to manage it, and the plans you can switch to. A plan only changes after the provider's verified webhook arrives. */
export function BillingPage() {
  const authStatus = useAuthStore((s) => s.status)
  const account = useAccountStore()
  const pricing = usePublicPricing()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string>()
  const [returned, setReturned] = useState(false)

  // the account snapshot (plan, credits, limits) is cached in the client store: re-read it every time this page opens, so a plan
  // the owner just edited (credits, storage, limits) shows its current values here instead of what was loaded at sign-in
  useEffect(() => { void useAccountStore.getState().refresh() }, [])

  // coming back from checkout: the webhook may take a moment, so re-read the account a few times (never assume success)
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('checkout') !== 'return') return
    setReturned(true)
    let n = 0
    const t = setInterval(() => { void useAccountStore.getState().refresh(); if (++n >= 6) clearInterval(t) }, 4000)
    return () => clearInterval(t)
  }, [])

  const d = account.data
  const sub = d?.subscription
  return (
    <Page title="Plans & billing">
      <PageHeader title="Plans & billing" icon="CreditCard" description="Your current plan and the options to change it." />
      {returned && <div className="mb-4" role="status"><Notice>If you just paid, your plan updates as soon as the payment provider confirms it. This can take a minute.</Notice></div>}
      {authStatus === 'unconfigured' && <SetupRequired missing={missingSupabaseVars()}>Accounts are not connected yet.</SetupRequired>}
      {authStatus !== 'unconfigured' && account.status === 'setup_required' && <SetupRequired missing={account.missing}>{account.error}</SetupRequired>}
      {authStatus !== 'unconfigured' && account.status === 'error' && !d && <Notice tone="danger">{account.error}</Notice>}
      {authStatus !== 'unconfigured' && account.status !== 'setup_required' && !d && account.status !== 'error' && <div className="flex items-center gap-2 py-6 text-[13px] text-muted"><Spinner size={14} />Loading…</div>}

      {d && (
        <div className="space-y-8">
          <Card className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="text-xs text-muted">Current plan</div>
                <div className="mt-1 flex items-center gap-2"><h2 className="text-xl font-semibold tracking-tight">{d.plan.display_name}</h2>{sub && <Badge color={sub.status === 'active' || sub.status === 'trialing' ? '#34a853' : '#ea4335'}>{STATUS_LABEL[sub.status] ?? sub.status}</Badge>}</div>
                <p className="mt-1 text-[13px] text-muted">
                  {sub && sub.billing_interval === 'yearly' ? 'Billed yearly' : sub ? 'Billed monthly' : 'Free plan, no payment needed'}
                  {sub?.current_period_end && (sub.cancel_at_period_end ? ` · ends ${format(new Date(sub.current_period_end), 'MMM d, yyyy')}` : ` · renews ${format(new Date(sub.current_period_end), 'MMM d, yyyy')}`)}
                </p>
                {sub?.status === 'payment_failed' || sub?.status === 'past_due' ? <p className="mt-2 text-[13px] text-danger">Your last payment did not go through. Update your payment method to keep your plan.</p> : null}
              </div>
              {d.manageUrl ? <a href={d.manageUrl} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center rounded-lg border border-line bg-surface px-4 text-[13px] font-medium hover:bg-subtle">Manage subscription</a> : sub ? <p className="max-w-56 text-xs text-muted">Manage or cancel from your payment provider’s account page.</p> : null}
            </div>
            <dl className="mt-5 grid gap-4 border-t border-line pt-4 sm:grid-cols-2 lg:grid-cols-4">
              <div><dt className="text-xs text-muted">Credits per month</dt><dd className="mt-0.5 text-[15px] font-medium">{d.plan.monthly_credits > 0 ? d.plan.monthly_credits.toLocaleString() : 'Starter credits only'}</dd></div>
              <div><dt className="text-xs text-muted">Credits available</dt><dd className="mt-0.5 text-[15px] font-medium"><Link to="/usage" className="hover:underline">{d.wallet.available}</Link></dd></div>
              <div><dt className="text-xs text-muted">AI actions per day</dt><dd className="mt-0.5 text-[15px] font-medium">{d.limits.daily_ai_operations == null ? 'Unlimited' : Number(d.limits.daily_ai_operations).toLocaleString()}</dd></div>
              <div><dt className="text-xs text-muted">Cloud storage</dt><dd className="mt-0.5 text-[15px] font-medium">{formatBytes(d.plan.storage_bytes)}</dd></div>
            </dl>
            <StorageMeter className="mt-4" used={d.storage.used_bytes} limit={d.storage.limit_bytes} />
          </Card>

          <section aria-label="Available plans">
            <h2 className="mb-4 text-[15px] font-semibold">Change plan</h2>
            {error && <div role="alert" className="mb-4"><Notice tone="danger">{error}</Notice></div>}
            {pricing.status === 'loading' && <div className="flex items-center gap-2 text-[13px] text-muted"><Spinner size={14} />Loading plans…</div>}
            {pricing.status === 'error' && (pricing.setup ? <SetupRequired missing={pricing.missing ?? []}>{pricing.message}</SetupRequired> : <Notice tone="danger">{pricing.message}</Notice>)}
            {pricing.status === 'ready' && (
              <PricingGrid
                snapshot={pricing.data.pricing}
                currentPlanId={d.plan.id}
                actionFor={(card, interval) =>
                  planAction(card, interval, {
                    signedIn: true,
                    billingConfigured: pricing.data.billingConfigured,
                    purchasable: pricing.data.purchasable,
                    currentPlanId: d.plan.id,
                    busyPlanId: busy,
                    onCheckout: (c, i) => {
                      setError(undefined)
                      setBusy(c.planId)
                      startCheckout(c.planId, i).then((url) => window.location.assign(url)).catch((e) => { setBusy(null); setError(errorMessage(e)) })
                    },
                  })
                }
              />
            )}
          </section>
        </div>
      )}
    </Page>
  )
}
