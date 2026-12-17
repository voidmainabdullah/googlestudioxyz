import { createFileRoute } from '@tanstack/react-router'
import { verifyStandardWebhook } from '#/lib/billingEvents'
import { adminClient } from '#/server/context'
import { primeRuntimeConfig, readConfig, readServerEnv } from '#/server/env'
import { ApiError, json, respond, setupRequired } from '#/server/http'
import { missingForWebhook, parseCrmPaymentEvent, readCrmPaymentConfig, storeCrmPaymentEvent } from '#/server/crmPayments'

/**
 * Whop webhook for CRM payment links (Whop dashboard > Webhooks: https://<site>/api/crm-payment-webhook). Signature-verified with
 * WHOP_CRM_WEBHOOK_SECRET (falls back to WHOP_WEBHOOK_SECRET). Events without Zedue CRM-link metadata are acknowledged and ignored.
 */
export const Route = createFileRoute('/api/crm-payment-webhook')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        respond(async () => {
          const raw = await request.text()
          if (!request.headers.get('webhook-signature')) throw new ApiError(401, 'invalid_signature', 'The webhook signature could not be verified.')
          const check = (secret: string) =>
            verifyStandardWebhook({ secret, headers: { id: request.headers.get('webhook-id'), timestamp: request.headers.get('webhook-timestamp'), signature: request.headers.get('webhook-signature') }, body: raw })
          let env = readServerEnv()
          let c = readCrmPaymentConfig(env)
          let verdict = c.webhookSecret ? await check(c.webhookSecret) : { ok: false }
          if (!verdict.ok) {
            await Promise.race([primeRuntimeConfig(), new Promise((r) => setTimeout(r, 1500))])
            env = readServerEnv()
            c = readCrmPaymentConfig(env)
            const missing = missingForWebhook(c)
            if (missing.length) throw setupRequired(missing)
            verdict = await check(c.webhookSecret)
          }
          if (!verdict.ok) throw new ApiError(401, 'invalid_signature', 'The webhook signature could not be verified.')
          const event = parseCrmPaymentEvent(raw)
          if (!event) return json({ ok: true, status: 'ignored' })
          let payload: unknown = null
          try {
            payload = JSON.parse(raw)
          } catch {
            /* parse already succeeded */
          }
          const status = await storeCrmPaymentEvent(adminClient(readConfig(env)), event, payload)
          return json({ ok: true, status })
        }),
    },
  },
})
