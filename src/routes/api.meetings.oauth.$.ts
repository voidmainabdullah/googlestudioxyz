import { createFileRoute } from '@tanstack/react-router'
import { adminClient } from '#/server/context'
import { primeRuntimeConfig, readConfig } from '#/server/env'
import { exchangeCode, saveToken, type OAuthProvider } from '#/server/meetings/providers'
import { publicOrigin } from '#/server/scheduling/status'

/**
 * OAuth landing for Zoom and Google: /api/meetings/oauth/<zoom|google>/callback?code&state. The one-time state row (created by
 * POST /api/meetings {action:'connect'} for a signed-in user) says whose connection this is; it expires after 15 minutes.
 */
const back = (origin: string, path: string, q: Record<string, string>) => Response.redirect(`${origin}${path}?${new URLSearchParams(q)}`, 302)

export const Route = createFileRoute('/api/meetings/oauth/$')({
  server: {
    handlers: {
      GET: async ({ request, params }: { request: Request; params: { _splat?: string } }) => {
        const origin = publicOrigin(request)
        const [provider, step] = (params._splat ?? '').split('/').filter(Boolean)
        if ((provider !== 'zoom' && provider !== 'google') || step !== 'callback') return back(origin, '/meetings', { connect_error: 'unknown_provider' })
        const url = new URL(request.url)
        const code = url.searchParams.get('code') ?? ''
        const state = url.searchParams.get('state') ?? ''
        if (url.searchParams.get('error')) return back(origin, '/meetings', { connect_error: url.searchParams.get('error') ?? 'denied' })
        try {
          await primeRuntimeConfig()
          const admin = adminClient(readConfig())
          const { data: row } = await admin.from('meeting_oauth_states').select('*').eq('state', state).eq('provider', provider).maybeSingle()
          if (row) await admin.from('meeting_oauth_states').delete().eq('state', state)
          if (!row || !code || Date.now() - new Date(row.created_at as string).getTime() > 15 * 60000) return back(origin, '/meetings', { connect_error: 'expired' })
          const tok = await exchangeCode(provider as OAuthProvider, code, `${origin}/api/meetings/oauth/${provider}/callback`)
          await saveToken(admin, row.user_id as string, provider as OAuthProvider, tok)
          return back(origin, (row.return_to as string) || '/meetings', { connected: provider })
        } catch (e) {
          console.error('[meetings] oauth callback', e instanceof Error ? e.message : e)
          return back(origin, '/meetings', { connect_error: 'failed' })
        }
      },
    },
  },
})
