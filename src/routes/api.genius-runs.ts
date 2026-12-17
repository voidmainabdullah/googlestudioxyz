import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { readServerEnv } from '#/genius/server/env'
import { crmRespond } from '#/server/crm/http'
import { primeRuntimeConfig, readConfig } from '#/server/env'
import { claimRun, finishRun, runApprovedAction } from '#/server/execution/grants'
import { grantDeps } from '#/server/execution/wiring'
import { ApiError, readJson, setupRequired } from '#/server/http'
import { safeEqual } from '#/server/scheduling/status'

const Hash = z.string().regex(/^[0-9a-f]{64}$/)
const Body = z.discriminatedUnion('op', [
  z.object({ op: z.literal('claim'), token: z.string().max(2000) }).strict(),
  z.object({ op: z.literal('action'), runId: z.string().max(80), actionId: z.string().max(160), planHash: Hash }).strict(),
  z.object({ op: z.literal('finish'), runId: z.string().max(80), planHash: Hash }).strict(),
])

/**
 * Machine endpoint for Temporal and Cloudflare Workflows. Authenticated by the service identity (ZEDUE_SERVICE_TOKEN, never a user
 * credential). A valid identity alone does nothing: each call is checked against the persisted grant for that run (see grants.ts).
 * Action content is read from the stored, hashed plan, so a runtime cannot execute anything the user did not approve.
 */
export const Route = createFileRoute('/api/genius-runs')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        crmRespond(async () => {
          await primeRuntimeConfig()
          const env = readServerEnv()
          const service = (env.ZEDUE_SERVICE_TOKEN ?? '').trim()
          if (service.length < 32) throw setupRequired(['ZEDUE_SERVICE_TOKEN'])
          const got = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
          if (!safeEqual(got, service)) throw new ApiError(401, 'unauthorized', 'Machine identity required.', { details: {} })
          const b = await readJson(request, (v) => Body.parse(v))
          const { grants, secret } = grantDeps({ env, config: readConfig() })
          if (b.op === 'claim') return { ok: true, ...(await claimRun(grants, secret, b.token)) }
          if (b.op === 'action') return { ok: true, ...(await runApprovedAction(grants, b)) }
          const run = await finishRun(grants, b)
          return { ok: true, state: run.state, lifecycle: run.lifecycle, verification: run.verification } as unknown as Record<string, unknown>
        }),
    },
  },
})
