import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { requireUser } from '#/server/context'
import { readServerEnv } from '#/server/env'
import { readJson, respond, setupRequired } from '#/server/http'
import { createWhopPaymentLink, listCrmPaymentEvents, missingForLinks, missingForWebhook, readCrmPaymentConfig } from '#/server/crmPayments'

const CreateLink = z.object({
  action: z.literal('create_link'),
  linkRef: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  title: z.string().min(1).max(200),
  amount: z.number().positive().max(1_000_000),
  currency: z.string().regex(/^[A-Za-z]{3}$/),
  redirectUrl: z.string().url().optional(),
})

/**
 * CRM payment tracking. GET: which provider features are configured + the caller's verified payment events (since ?since=).
 * POST create_link: a Whop one-time checkout for a CRM payment link.
 */
export const Route = createFileRoute('/api/crm-payments')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          const c = readCrmPaymentConfig(readServerEnv())
          const since = new URL(request.url).searchParams.get('since') ?? undefined
          const events = await listCrmPaymentEvents(ctx.admin, ctx.userId, since)
          return { ok: true, links: { missing: missingForLinks(c) }, webhook: { missing: missingForWebhook(c) }, events }
        }),
      POST: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          const c = readCrmPaymentConfig(readServerEnv())
          const missing = missingForLinks(c)
          if (missing.length) throw setupRequired(missing)
          const input = await readJson(request, (v) => CreateLink.parse(v))
          const out = await createWhopPaymentLink(c, { ...input, userId: ctx.userId })
          return { ok: true, ...out }
        }),
    },
  },
})
