import { createFileRoute } from '@tanstack/react-router'
import { ApiError, respond } from '#/server/http'
import { emailInbound } from '#/server/integrations/webhooks'

/** Inbound email: /api/webhooks/email/<provider>/<private inbound key> (shown on the Integrations page once a provider is enabled). */
export const Route = createFileRoute('/api/webhooks/email/$')({
  server: {
    handlers: {
      POST: ({ request, params }: { request: Request; params: { _splat?: string } }) =>
        respond(async () => {
          const [provider, key, ...rest] = (params._splat ?? '').split('/').filter(Boolean)
          if (!provider || !key || rest.length) throw new ApiError(404, 'not_found', 'Unknown inbound address.')
          return emailInbound(request, provider, key)
        }),
    },
  },
})
