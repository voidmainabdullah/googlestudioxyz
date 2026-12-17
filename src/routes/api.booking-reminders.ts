import { createFileRoute } from '@tanstack/react-router'
import { readServerEnv } from '#/genius/server/env'
import { adminClient } from '#/server/context'
import { primeRuntimeConfig, readConfig } from '#/server/env'
import { ApiError, respond, setupRequired } from '#/server/http'
import { runReminders } from '#/server/scheduling/booking'
import { safeEqual } from '#/server/scheduling/status'

/**
 * Sends booking reminders that are due. Call it from any scheduler (cron-job.org, GitHub Actions, a Cloudflare cron Worker…)
 * every 5–15 minutes with `Authorization: Bearer <CRON_SECRET>`. Each reminder is claimed before it is sent, so overlapping
 * runs never send one twice.
 */
const run = ({ request }: { request: Request }) =>
  respond(async () => {
    await primeRuntimeConfig()
    const secret = (readServerEnv().CRON_SECRET ?? '').trim()
    if (!secret) throw setupRequired(['CRON_SECRET'])
    const got = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    if (!safeEqual(got, secret)) throw new ApiError(401, 'unauthorized', 'Send the CRON_SECRET as a bearer token.')
    return { ok: true, ...(await runReminders(adminClient(readConfig()))) }
  })

export const Route = createFileRoute('/api/booking-reminders')({
  server: { handlers: { GET: run, POST: run } },
})
