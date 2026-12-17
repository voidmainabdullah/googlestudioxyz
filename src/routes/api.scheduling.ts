import { createFileRoute } from '@tanstack/react-router'
import { requireUser } from '#/server/context'
import { ApiError, readJson, respond } from '#/server/http'
import { deleteType, hostCancel, hostOverview, markSynced, saveProfile, saveType, syncBusy, unsynced } from '#/server/scheduling/booking'
import { integrationStatus } from '#/server/scheduling/status'

/**
 * The host's own booking setup. GET returns the profile, meeting types, booking history and integration status (or, with
 * ?unsynced=1, the bookings the browser still has to copy into the CRM). POST { action, ... } changes one thing.
 */
export const Route = createFileRoute('/api/scheduling')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          if (new URL(request.url).searchParams.get('unsynced')) return { ok: true, bookings: await unsynced(ctx.admin, ctx.userId) }
          const [overview, status] = await Promise.all([hostOverview(ctx.admin, ctx.userId), integrationStatus(ctx.admin, ctx.userId)])
          return { ok: true, ...overview, status, email: ctx.email ?? '' }
        }),
      POST: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          const body = await readJson(request, (v) => {
            if (!v || typeof v !== 'object' || typeof (v as { action?: unknown }).action !== 'string') throw new Error('action is required')
            return v as Record<string, unknown> & { action: string }
          })
          switch (body.action) {
            case 'saveProfile':
              return { ok: true, profile: await saveProfile(ctx.admin, ctx.userId, (body.profile ?? {}) as Record<string, unknown>) }
            case 'saveType':
              return { ok: true, type: await saveType(ctx.admin, ctx.userId, (body.type ?? {}) as Record<string, unknown>) }
            case 'deleteType':
              await deleteType(ctx.admin, ctx.userId, String(body.id ?? ''))
              return { ok: true }
            case 'cancelBooking':
              return { ok: true, booking: await hostCancel(ctx.admin, ctx.userId, String(body.id ?? ''), String(body.reason ?? '')) }
            case 'syncBusy':
              return { ok: true, ...(await syncBusy(ctx.admin, ctx.userId, body.blocks)) }
            case 'markSynced':
              return { ok: true, ...(await markSynced(ctx.admin, ctx.userId, body.items)) }
            default:
              throw new ApiError(400, 'bad_request', `Unknown action "${body.action}".`)
          }
        }),
    },
  },
})
