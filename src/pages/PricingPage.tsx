import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Wordmark } from '#/components/brand/Logo'
import { LoadingScreen } from '#/components/brand/LoadingScreen'
import { PricingGrid } from '#/components/pricing/PricingCards'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { Notice } from '#/components/ui/misc'
import { buttonClass } from '#/components/ui/Button'
import { ThemeToggle } from '#/components/layout/ThemeToggle'
import { useAuthStore } from '#/genius/auth/authStore'
import { errorMessage } from '#/lib/api'
import { planAction, startCheckout, usePublicPricing } from '#/lib/pricingClient'

/** Public pricing page: renders whatever the owner published in the pricing editor. Nothing here is hard-coded. */
export function PricingPage() {
  const state = usePublicPricing()
  const status = useAuthStore((s) => s.status)
  const signedIn = status === 'signedIn'
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string>()

  return (
    <div className="min-h-screen bg-app">
      <header className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
        <Link to="/" aria-label="Zedue home"><Wordmark height={30} /></Link>
        <nav className="flex items-center gap-1.5">
          <ThemeToggle />
          {signedIn ? (
            <Link to="/genius" className={buttonClass('primary')}>Open Zedue</Link>
          ) : (
            <>
              <Link to="/login" className="inline-flex h-9 items-center rounded-lg px-3 text-[13px] font-medium text-muted hover:text-fg">Sign in</Link>
              <Link to="/signup" className={buttonClass('primary')}>Get started</Link>
            </>
          )}
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-4 pt-8 pb-20 sm:px-6">
        {state.status === 'loading' && <div className="h-64"><LoadingScreen overlay /></div>}
        {state.status === 'error' && (
          <div className="mx-auto max-w-lg pt-10">
            {state.setup ? <SetupRequired missing={state.missing ?? []} title="Pricing not available yet">The pricing page reads its plans from the database.</SetupRequired> : <Notice tone="danger">{state.message}</Notice>}
          </div>
        )}
        {state.status === 'ready' && (
          <>
            <div className="mx-auto mb-10 max-w-2xl text-center">
              <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{state.data.pricing.headline}</h1>
              {state.data.pricing.subheadline && <p className="mt-3 text-[15px] text-muted">{state.data.pricing.subheadline}</p>}
            </div>
            {error && <div role="alert" className="mx-auto mb-6 max-w-lg"><Notice tone="danger">{error}</Notice></div>}
            <PricingGrid
              snapshot={state.data.pricing}
              actionFor={(card, interval) =>
                planAction(card, interval, {
                  signedIn,
                  billingConfigured: state.data.billingConfigured,
                  purchasable: state.data.purchasable,
                  busyPlanId: busy,
                  onCheckout: (c, i) => {
                    setError(undefined)
                    setBusy(c.planId)
                    startCheckout(c.planId, i).then((url) => window.location.assign(url)).catch((e) => { setBusy(null); setError(errorMessage(e)) })
                  },
                })
              }
            />
          </>
        )}
      </main>
    </div>
  )
}
