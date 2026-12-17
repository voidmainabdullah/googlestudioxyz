import { createFileRoute } from '@tanstack/react-router'
import { requireUser } from '#/server/context'
import { DAILY_AI_LIMIT_KEY, getActionCosts, getWallet } from '#/server/credits'
import { loadEntitlements } from '#/server/features'
import { ApiError, json, respond } from '#/server/http'

/**
 * Credits page data: wallet, upcoming expirations, transaction history, recent AI usage, the action cost table and the user's plan
 * allowances. Everything is read from the database per request and sent with `Cache-Control: no-store` so an owner edit (action
 * cost, plan credits, daily limit) shows up on the next load.
 */
export const Route = createFileRoute('/api/credits')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          const wallet = await getWallet(ctx)
          const startOfDay = new Date()
          startOfDay.setUTCHours(0, 0, 0, 0)
          const [tx, usage, costs, ent, today] = await Promise.all([
            ctx.admin.from('credit_transactions').select('id, type, amount, balance_after, source, reason, created_at').eq('user_id', ctx.userId).order('created_at', { ascending: false }).limit(100),
            ctx.admin.from('ai_usage_records').select('id, action_key, status, credits_charged, created_at').eq('user_id', ctx.userId).order('created_at', { ascending: false }).limit(30),
            getActionCosts(ctx),
            loadEntitlements(ctx, ctx.userId),
            ctx.admin.from('credit_reservations').select('id', { count: 'exact', head: true }).eq('user_id', ctx.userId).gte('created_at', startOfDay.toISOString()).in('status', ['reserved', 'committed']),
          ])
          if (tx.error || usage.error) throw new ApiError(500, 'db_error', 'Could not load your credit history.')
          const daily = ent.limits[DAILY_AI_LIMIT_KEY]
          return json(
            {
              ok: true,
              wallet,
              transactions: tx.data ?? [],
              usage: usage.data ?? [],
              costs: costs.filter((c) => c.is_active),
              plan: { name: ent.plan.display_name, monthlyCredits: ent.plan.monthly_credits, dailyAiOperations: daily === undefined || daily === null ? null : Number(daily), usedToday: today.count ?? 0 },
            },
            200,
            { 'cache-control': 'no-store' },
          )
        }),
    },
  },
})
