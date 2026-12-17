import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { activeProvider, getAdapter } from '#/server/billing'
import { requireUser } from '#/server/context'
import { readServerEnv } from '#/server/env'
import { ApiError, readJson, respond } from '#/server/http'

const Body = z.object({ planId: z.string().uuid(), interval: z.enum(['monthly', 'yearly']) })

/**
 * Starts a checkout with the configured billing provider. Nothing is activated here: the subscription is only a PENDING row
 * carrying a reference; it becomes active when the provider's signed webhook confirms the payment. With no provider configured the
 * answer is "Billing not configured", never a fake success.
 */
export const Route = createFileRoute('/api/billing/checkout')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          const env = readServerEnv()
          const adapter = getAdapter(activeProvider(env))
          const missing = adapter ? adapter.missing(ctx.config) : ['BILLING_PROVIDER']
          if (!adapter || missing.length) throw new ApiError(503, 'billing_not_configured', 'Billing not configured. The owner needs to finish payment setup first.', { missing })
          const { planId, interval } = await readJson(request, (v) => Body.parse(v))

          const { data: plan } = await ctx.admin.from('plans').select('id, display_name, is_active, subscribable, is_free, provider_plan_id_monthly, provider_plan_id_yearly').eq('id', planId).maybeSingle()
          if (!plan || !plan.is_active || !plan.subscribable || plan.is_free) throw new ApiError(409, 'plan_unavailable', 'That plan cannot be purchased online.')
          const providerPlanId = (interval === 'yearly' ? plan.provider_plan_id_yearly : plan.provider_plan_id_monthly) as string | null
          if (!providerPlanId) throw new ApiError(409, 'billing_not_configured', `Billing not configured for the ${interval} ${plan.display_name} plan yet.`)

          const { data: live } = await ctx.admin.from('user_subscriptions').select('plan_id, billing_interval, status').eq('user_id', ctx.userId).in('status', ['active', 'trialing']).limit(1)
          if (live?.[0] && live[0].plan_id === planId && live[0].billing_interval === interval) throw new ApiError(409, 'already_subscribed', 'You are already on this plan.')

          // stale pending checkouts are closed so only the newest reference is live
          await ctx.admin.from('user_subscriptions').update({ status: 'expired' }).eq('user_id', ctx.userId).eq('status', 'pending')
          const checkoutRef = crypto.randomUUID()
          const ins = await ctx.admin.from('user_subscriptions').insert({ user_id: ctx.userId, plan_id: planId, billing_interval: interval, status: 'pending', provider: adapter.id, checkout_ref: checkoutRef, provider_plan_id: providerPlanId })
          if (ins.error) throw new ApiError(500, 'db_error', 'Could not start the checkout. Please try again.')

          const origin = ctx.config.siteUrl || new URL(request.url).origin
          try {
            const { url } = await adapter.createCheckout(ctx.config, { providerPlanId, planName: plan.display_name, interval, user: { id: ctx.userId, email: ctx.email }, checkoutRef, returnUrl: `${origin}/billing?checkout=return` })
            return { ok: true, url }
          } catch (e) {
            console.error('[billing] checkout failed:', e instanceof Error ? e.message : e)
            throw new ApiError(502, 'checkout_failed', 'The payment provider could not start the checkout. Please try again.')
          }
        }),
    },
  },
})
