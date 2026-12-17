import { createFileRoute } from '@tanstack/react-router'
import { requireUser } from '#/server/context'
import { ApiError, readJson, respond, setupRequired } from '#/server/http'
import { authorizeUrl, deleteToken, oauthApp, type OAuthProvider } from '#/server/meetings/providers'
import { cancelVideoMeeting, createVideoMeeting, listVideoMeetings, parseMeetingRequest, updateVideoMeeting } from '#/server/meetings/service'
import { newToken } from '#/server/scheduling/booking'
import { integrationStatus, publicOrigin } from '#/server/scheduling/status'

/**
 * Zoom / Google Meet meetings of the signed-in user. GET lists meetings, their history and connection status.
 * POST { action: create | update | cancel | connect | disconnect, ... }.
 */
const isProvider = (v: unknown): v is OAuthProvider => v === 'zoom' || v === 'google'

export const Route = createFileRoute('/api/meetings')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          const [list, status] = await Promise.all([listVideoMeetings(ctx.admin, ctx.userId), integrationStatus(ctx.admin, ctx.userId)])
          return { ok: true, ...list, status }
        }),
      POST: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          const body = await readJson(request, (v) => (v ?? {}) as Record<string, unknown>)
          const host = { email: ctx.email, name: ctx.email?.split('@')[0] }
          const parse = () => {
            try {
              return parseMeetingRequest(body.meeting)
            } catch (e) {
              throw new ApiError(400, 'bad_request', e instanceof Error ? e.message : 'Invalid meeting')
            }
          }
          switch (body.action) {
            case 'create':
              return { ok: true, meeting: await createVideoMeeting(ctx.admin, ctx.userId, host, parse()) }
            case 'update':
              return { ok: true, meeting: await updateVideoMeeting(ctx.admin, ctx.userId, host, String(body.id ?? ''), parse()) }
            case 'cancel':
              return { ok: true, meeting: await cancelVideoMeeting(ctx.admin, ctx.userId, host, String(body.id ?? '')) }
            case 'connect': {
              if (!isProvider(body.provider)) throw new ApiError(400, 'bad_request', 'provider must be zoom or google')
              const app = oauthApp(body.provider)
              if (app.missing.length) throw setupRequired(app.missing)
              const state = newToken()
              const returnTo = typeof body.returnTo === 'string' && /^\/[A-Za-z0-9/_-]*$/.test(body.returnTo) ? body.returnTo : '/meetings'
              const { error } = await ctx.admin.from('meeting_oauth_states').insert({ state, user_id: ctx.userId, provider: body.provider, return_to: returnTo })
              if (error) throw new ApiError(500, 'db_error', 'Could not start the connection. Did you run migration 0200_scheduling.sql?')
              const redirectUri = `${publicOrigin(request)}/api/meetings/oauth/${body.provider}/callback`
              return { ok: true, url: authorizeUrl(body.provider, app.clientId, redirectUri, state) }
            }
            case 'disconnect':
              // existing meetings and CRM records stay; only the stored authorization is removed
              if (!isProvider(body.provider)) throw new ApiError(400, 'bad_request', 'provider must be zoom or google')
              await deleteToken(ctx.admin, ctx.userId, body.provider)
              return { ok: true }
            default:
              throw new ApiError(400, 'bad_request', 'Unknown action.')
          }
        }),
    },
  },
})
