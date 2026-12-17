import { RateLimiter } from '#/genius/ai/cache'
import { adminClient } from '#/server/context'
import type { CrmCtx } from '#/server/crm/context'
import { getWallet } from '#/server/credits'
import { missingForAi } from '#/server/env'
import { ApiError, setupRequired } from '#/server/http'
import { getStorage, listFiles } from '#/server/storage'
import { buildAiDeps } from '#/server/ai/pipeline'
import { ask, runPlan, runTool, type DataDeps, type GeniusDataBody } from './assistant'
import type { AccountTools } from './dataTools'

const limiter = new RateLimiter(30, 60_000)

/** Credits, storage and files of the verified user; only available when the server holds the service-role key. */
export function accountToolsFor(ctx: CrmCtx): AccountTools | undefined {
  if (!ctx.config.serviceRoleKey) return undefined
  const admin = adminClient(ctx.config)
  const me = { admin, userId: ctx.userId }
  return {
    creditBalance: async () => {
      const w = await getWallet(me)
      return { available: w.available, reserved: w.reserved, upcoming_expirations: w.upcoming_expirations.slice(0, 5) }
    },
    storageUsage: () => getStorage(me),
    listFiles: async () => (await listFiles(me)).slice(0, 20).map((f) => ({ name: f.file_name, size_bytes: f.size_bytes, uploaded_at: f.created_at })),
  }
}

/** POST /api/genius-data: one direct tool call, an approved plan, or a question for the model. */
export async function handleGeniusData(ctx: CrmCtx, body: GeniusDataBody): Promise<Record<string, unknown>> {
  if (!limiter.take(ctx.userId, `genius-data:${body.op}`)) throw new ApiError(429, 'rate_limited', 'You are sending requests too quickly. Wait a few seconds and try again.', { details: {} })
  const deps: DataDeps = { repo: ctx.repo, userId: ctx.userId, account: accountToolsFor(ctx) }
  switch (body.op) {
    case 'tool':
      return runTool(deps, body.workspaceId, body.call, body.confirmed)
    case 'plan':
      return { ...(await runPlan(deps, body)) }
    case 'ask': {
      const missing = missingForAi(ctx.config)
      if (missing.length) throw setupRequired(missing)
      const memory = ctx.config.serviceRoleKey && ctx.config.supabaseUrl ? buildAiDeps({ supabaseUrl: ctx.config.supabaseUrl, serviceRoleKey: ctx.config.serviceRoleKey, geminiKey: ctx.config.ai?.apiKey, userId: ctx.userId }) : undefined
      return { ok: true, ...(await ask({ ...deps, ai: ctx.config.ai, memory }, body)) }
    }
  }
}
