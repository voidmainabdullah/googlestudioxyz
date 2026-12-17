import { createFileRoute } from '@tanstack/react-router'
import { primeRuntimeConfig } from '#/server/env'
import { respond } from '#/server/http'
import { whatsappReceive, whatsappVerify } from '#/server/integrations/webhooks'

/**
 * WhatsApp Cloud API webhook (configure in the Meta app: WhatsApp > Configuration > Webhook).
 * GET answers Meta's verification handshake; POST is accepted only with a valid X-Hub-Signature-256.
 */
export const Route = createFileRoute('/api/webhooks/whatsapp')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => respond(async () => (await primeRuntimeConfig(), whatsappVerify(request))),
      POST: ({ request }: { request: Request }) => respond(async () => (await primeRuntimeConfig(), whatsappReceive(request))),
    },
  },
})
