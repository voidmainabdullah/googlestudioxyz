import { createFileRoute } from '@tanstack/react-router'
import { adminClient } from '#/server/context'
import { primeRuntimeConfig, readConfig } from '#/server/env'
import { ApiError, readJson, respond } from '#/server/http'
import { book, cancelByToken, manageView, parseBookInput, publicPage, publicSlots, rescheduleByToken } from '#/server/scheduling/booking'
import { publicOrigin } from '#/server/scheduling/status'

/**
 * Public booking API (no sign-in). The host is identified by their page slug; an invitee manages a booking only with the
 * secret token from their confirmation (stored hashed).
 *   GET  page/<slug>                       host name, time zone and meeting types
 *   GET  slots/<slug>/<type>?from&to&duration
 *   POST book                              { slug, type, start, duration, name, email, timezone, ... }
 *   GET  manage/<token>
 *   POST manage/<token>                    { action: 'cancel', reason } | { action: 'reschedule', start }
 */
const parts = (p: { _splat?: string }) => (p._splat ?? '').replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)

export const Route = createFileRoute('/api/booking/$')({
  server: {
    handlers: {
      GET: ({ request, params }: { request: Request; params: { _splat?: string } }) =>
        respond(async () => {
          const admin = adminClient(readConfig())
          const [kind, a, b] = parts(params)
          const q = new URL(request.url).searchParams
          if (kind === 'page' && a) return { ok: true, page: await publicPage(admin, a) }
          if (kind === 'slots' && a && b) return { ok: true, ...(await publicSlots(admin, a, b, q.get('from') ?? '', q.get('to') ?? '', q.get('duration'))) }
          if (kind === 'manage' && a) return { ok: true, ...(await manageView(admin, a)) }
          throw new ApiError(404, 'not_found', 'Not found.')
        }),
      POST: ({ request, params }: { request: Request; params: { _splat?: string } }) =>
        respond(async () => {
          await primeRuntimeConfig()
          const admin = adminClient(readConfig())
          const [kind, a] = parts(params)
          if (kind === 'book') {
            const input = await readJson(request, parseBookInput)
            return { ok: true, ...(await book(admin, input, { origin: publicOrigin(request) })) }
          }
          if (kind === 'manage' && a) {
            const body = await readJson(request, (v) => (v ?? {}) as Record<string, unknown>)
            if (body.action === 'cancel') return { ok: true, ...(await cancelByToken(admin, a, String(body.reason ?? ''))) }
            if (body.action === 'reschedule') {
              const start = new Date(String(body.start ?? ''))
              if (Number.isNaN(start.getTime())) throw new ApiError(400, 'bad_request', 'Pick a new time.')
              return { ok: true, ...(await rescheduleByToken(admin, a, start, { origin: publicOrigin(request) })) }
            }
            throw new ApiError(400, 'bad_request', 'Unknown action.')
          }
          throw new ApiError(404, 'not_found', 'Not found.')
        }),
    },
  },
})
