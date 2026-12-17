import { createFileRoute } from '@tanstack/react-router'
import { activeProvider, getAdapter } from '#/server/billing'
import { persistBillingEvent, processBillingEvent } from '#/server/billing/process'
import { adminClient } from '#/server/context'
import { primeRuntimeConfig, readConfig, readServerEnv } from '#/server/env'
import { ApiError, json, respond, setupRequired } from '#/server/http'

/**
 * Generic, signature-verified billing webhook. The ONLY thing that can activate a subscription or grant plan credits is a
 * verified event arriving here. The provider is chosen by BILLING_PROVIDER (default whop); verification, parsing and the
 * provider's event vocabulary live in the adapter, everything after that is provider-agnostic.
 */
export const Route = createFileRoute('/api/billing/webhook')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        respond(async () => {
          const raw = await request.text()
          // Fast path: no signature headers means reject immediately, with no remote config load.
          if (!request.headers.get('webhook-signature')) throw new ApiError(401, 'invalid_signature', 'The webhook signature could not be verified.')
          const resolve = () => {
            const env = readServerEnv()
            const config = readConfig(env)
            return { env, config, adapter: getAdapter(activeProvider(env)) }
          }
          // Verify with deployment bindings first; only load owner-managed config (bounded) if that fails, e.g. a rotated secret.
          let ctx = resolve()
          let verdict = ctx.adapter && !ctx.adapter.missing(ctx.config).length ? await ctx.adapter.verifyWebhook(ctx.config, request.headers, raw) : { ok: false }
          if (!verdict.ok) {
            await Promise.race([primeRuntimeConfig(), new Promise((r) => setTimeout(r, 1500))])
            ctx = resolve()
            if (!ctx.adapter) throw new ApiError(503, 'billing_not_configured', 'Billing not configured: unknown BILLING_PROVIDER.')
            const missing = ctx.adapter.missing(ctx.config)
            if (missing.length) throw setupRequired(missing)
            verdict = await ctx.adapter.verifyWebhook(ctx.config, request.headers, raw)
          }
          if (!verdict.ok) throw new ApiError(401, 'invalid_signature', 'The webhook signature could not be verified.')
          const { config, adapter } = ctx
          if (!adapter) throw new ApiError(503, 'billing_not_configured', 'Billing not configured.')

          const event = adapter.parseEvent(raw)
          if (!event) return json({ ok: true, status: 'ignored', detail: 'unsupported event type' })

          let payload: unknown = {}
          try {
            payload = JSON.parse(raw)
          } catch {
            /* parseEvent already succeeded, so this cannot happen; keep the guard */
          }
          // Durable-first mode (BILLING_ASYNC_PROCESSING=1, needs migration 0650 and a drain scheduler): persist, let the outbox trigger
          // enqueue it, acknowledge. Processing happens in /api/queue-drain. Default stays synchronous so nothing is left unprocessed.
          if (readServerEnv().BILLING_ASYNC_PROCESSING === '1') {
            const stored = await persistBillingEvent(adminClient(config), event, payload)
            return json({ ok: true, status: stored === 'stored' ? 'queued' : 'duplicate' }, stored === 'stored' ? 202 : 200)
          }
          // a thrown error returns 500 on purpose: the provider retries, and every step is idempotent
          const result = await processBillingEvent(adminClient(config), event, payload)
          return json({ ok: result.status !== 'failed', ...result }, result.status === 'failed' ? 202 : 200)
        }),
    },
  },
})
