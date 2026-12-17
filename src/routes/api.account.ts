import { createFileRoute } from '@tanstack/react-router'
import { requireUser } from '#/server/context'
import { getWallet, getActionCosts } from '#/server/credits'
import { loadEntitlements } from '#/server/features'
import { respond } from '#/server/http'
import { isOwner } from '#/server/owner'
import { getStorage } from '#/server/storage'

/**
 * One call that tells the app who the user is and what they may do: plan, feature matrix, limits, subscription, credits,
 * storage. It also provisions the account lazily (wallet, storage row, due free credits) as a safety net for the sign-up trigger.
 */
export const Route = createFileRoute('/api/account')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          await ctx.admin.rpc('provision_user', { p_user: ctx.userId })
          const [ent, wallet, storage, costs, owner] = await Promise.all([loadEntitlements(ctx, ctx.userId), getWallet(ctx), getStorage(ctx), getActionCosts(ctx), isOwner(ctx)])
          const manage = ctx.config.billingManageUrl || (ent.subscription?.provider === 'whop' ? 'https://whop.com/@me/settings/memberships/' : '')
          return {
            ok: true,
            user: { id: ctx.userId, email: ctx.email ?? null },
            isOwner: owner,
            plan: ent.plan,
            features: ent.features,
            limits: ent.limits,
            subscription: ent.subscription,
            manageUrl: manage || null,
            wallet,
            storage,
            costs: costs.filter((c) => c.is_active),
          }
        }),
    },
  },
})
