import { createFileRoute } from '@tanstack/react-router'
import { activeProvider, billingConfigured, getAdapter } from '#/server/billing'
import { adminClient } from '#/server/context'
import { readConfig, readServerEnv } from '#/server/env'
import { ApiError, json, respond } from '#/server/http'
import { getPublicPricing } from '#/server/pricing'

/**
 * Public: the published pricing page content over LIVE plan facts (see server/pricing.ts). Contains no user data and no secrets.
 * Never cached (`no-store`): a price, credit or limit edit by the owner must be visible on the next page view, in the browser and
 * at the edge. Config is read per request, not at module load.
 */
export const Route = createFileRoute('/api/pricing')({
  server: {
    handlers: {
      GET: () =>
        respond(async () => {
          const config = readConfig()
          const admin = adminClient(config)
          const pricing = await getPublicPricing(admin)
          // purchasability is live (never snapshotted): a plan can be bought only when billing is configured and the plan maps to the provider
          const { data, error } = await admin.from('plans').select('id, provider_plan_id_monthly, provider_plan_id_yearly, subscribable, is_active')
          if (error) throw new ApiError(500, 'db_error', 'Pricing is not available right now. Please try again.')
          const configured = billingConfigured(config, getAdapter(activeProvider(readServerEnv())))
          const purchasable: Record<string, { monthly: boolean; yearly: boolean }> = {}
          for (const p of data ?? []) purchasable[p.id as string] = { monthly: configured && p.is_active && p.subscribable && !!p.provider_plan_id_monthly, yearly: configured && p.is_active && p.subscribable && !!p.provider_plan_id_yearly }
          return json({ ok: true, pricing, billingConfigured: configured, purchasable }, 200, { 'cache-control': 'no-store' })
        }),
    },
  },
})
