import { createFileRoute } from '@tanstack/react-router'
import { respond } from '#/server/http'
import { zendeskWebhook } from '#/server/integrations/webhooks'

/** Zendesk webhook: /api/webhooks/zendesk/<private webhook key>, signed with the webhook's signing secret. */
export const Route = createFileRoute('/api/webhooks/zendesk/$')({
  server: {
    handlers: {
      POST: ({ request, params }: { request: Request; params: { _splat?: string } }) => respond(() => zendeskWebhook(request, (params._splat ?? '').replace(/\/+$/, ''))),
    },
  },
})
