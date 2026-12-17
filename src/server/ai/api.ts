import { z } from 'zod'
import { RateLimiter } from '#/genius/ai/cache'
import type { Ctx } from '../context'
import { ApiError } from '../http'
import { requireOwner } from '../owner'
import { geniGateway } from './gateway'
import { INJECTION_PATTERN_IDS } from './injection'
import { resetMemoryHealth } from './memoryRepo'
import { metricsSnapshot } from './metrics'
import { buildAiDeps, forgetEverything, warmWorkingMemory, type AiDeps } from './pipeline'
import type { Principal } from './memoryRepo'

/**
 * Server handlers behind /api/ai-prefetch, /api/ai-memory and the owner's AI health view. The principal is always built from
 * the verified session in `ctx`; request bodies never carry a tenant or user id.
 */
export const depsFor = (ctx: Ctx, f?: typeof fetch): { deps: AiDeps; principal: Principal } =>
  buildAiDeps({ supabaseUrl: ctx.config.supabaseUrl, serviceRoleKey: ctx.config.serviceRoleKey, geminiKey: ctx.config.ai?.apiKey, userId: ctx.userId, fetch: f })

const prefetchLimiter = new RateLimiter(3, 60_000)
const memoryLimiter = new RateLimiter(10, 60_000)

export const PrefetchBody = z.object({ surface: z.enum(['geni', 'studio']).default('geni'), workspace: z.string().max(2000).optional() }).strict()

/** Warm the isolate's working memory. Cheap, rate limited, and never an error the user sees. */
export async function handlePrefetch(ctx: Ctx, body: z.infer<typeof PrefetchBody>, f?: typeof fetch) {
  if (!prefetchLimiter.take(ctx.userId, 'prefetch')) return { ok: true, warmed: false, reason: 'rate_limited' }
  try {
    const { deps, principal } = depsFor(ctx, f)
    const r = await warmWorkingMemory(deps, principal, body.workspace)
    return { ok: true, warmed: true, ...r }
  } catch {
    return { ok: true, warmed: false }
  }
}

export const MemoryBody = z.discriminatedUnion('action', [z.object({ action: z.literal('list') }).strict(), z.object({ action: z.literal('export') }).strict(), z.object({ action: z.literal('forget'), confirm: z.literal(true) }).strict()])

/** list / export / forget the caller's own AI memory */
export async function handleMemory(ctx: Ctx, body: z.infer<typeof MemoryBody>, f?: typeof fetch) {
  if (!memoryLimiter.take(ctx.userId, 'memory')) throw new ApiError(429, 'rate_limited', 'You are sending requests too quickly. Wait a few seconds and try again.')
  const { deps, principal } = depsFor(ctx, f)
  const health = deps.repo ? await deps.repo.health(true) : { configured: false, migrated: null, enabled: false, reason: 'not configured' }
  switch (body.action) {
    case 'list':
      return { ok: true, enabled: health.enabled, health, facts: deps.repo?.enabled ? await deps.repo.listFacts(100) : [], summaries: deps.repo?.enabled ? await deps.repo.recentSummaries(10) : [] }
    case 'export':
      return { ok: true, enabled: health.enabled, health, exportedAt: new Date().toISOString(), data: deps.repo?.enabled ? await deps.repo.exportAll() : { facts: [], summaries: [], knowledge: [], conversations: [] } }
    case 'forget': {
      const r = await forgetEverything(deps, principal)
      if (health.enabled && !r.purged) throw new ApiError(502, 'forget_failed', 'Your AI memory could not be erased right now. Nothing was changed; please try again.')
      return { ok: true, enabled: health.enabled, purged: r.purged ?? {}, cachesCleared: true }
    }
  }
}

interface AuditRow {
  route: string | null
  latency_ms: number | null
  cache_hit: boolean
  outcome: string
  stage_ms: Record<string, number> | null
  flags: string[] | null
  model?: string | null
  tokens_in?: number | null
  tokens_out?: number | null
}

/** Durable view across all isolates (owner only, all tenants, counts and timings only): the last 24 h of ai_audit_log. */
export function summarizeAudit(rows: AuditRow[]) {
  const n = rows.length
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0)
  const stageNames = new Set(rows.flatMap((r) => Object.keys(r.stage_ms ?? {})))
  return {
    requests: n,
    cacheHitRate: n ? Number((rows.filter((r) => r.cache_hit).length / n).toFixed(3)) : 0,
    avgLatencyMs: avg(rows.map((r) => r.latency_ms).filter((x): x is number => typeof x === 'number')),
    byOutcome: rows.reduce<Record<string, number>>((m, r) => ((m[r.outcome] = (m[r.outcome] ?? 0) + 1), m), {}),
    byRoute: rows.reduce<Record<string, number>>((m, r) => ((m[r.route ?? 'unknown'] = (m[r.route ?? 'unknown'] ?? 0) + 1), m), {}),
    avgStageMs: Object.fromEntries([...stageNames].sort().map((s) => [s, avg(rows.map((r) => r.stage_ms?.[s]).filter((x): x is number => typeof x === 'number'))])),
    /** model calls from the durable audit log, so it adds up across every server isolate (unlike the in-memory counters) */
    usage: {
      byModel: rows.reduce<Record<string, { requests: number; tokensIn: number; tokensOut: number }>>((m, r) => {
        if (!r.model || r.model === 'cache' || r.cache_hit) return m
        const u = (m[r.model] ??= { requests: 0, tokensIn: 0, tokensOut: 0 })
        u.requests += 1
        u.tokensIn += r.tokens_in ?? 0
        u.tokensOut += r.tokens_out ?? 0
        return m
      }, {}),
    },
    injectionFlags: rows.filter((r) => (r.flags ?? []).some((f) => INJECTION_PATTERN_IDS.has(f))).length,
  }
}

async function auditSummary(ctx: Ctx) {
  const since = new Date(Date.now() - 86_400_000).toISOString()
  const { data, error } = await ctx.admin.from('ai_audit_log').select('route, latency_ms, cache_hit, outcome, stage_ms, flags, model, tokens_in, tokens_out').gte('created_at', since).order('created_at', { ascending: false }).limit(2000)
  if (error) return null
  return summarizeAudit((data ?? []) as AuditRow[])
}

/** Owner-only: AI pipeline health and metrics for this isolate. */
export async function aiHealth(ctx: Ctx, o: { recheck?: boolean } = {}, f?: typeof fetch) {
  await requireOwner(ctx)
  const { deps } = depsFor(ctx, f)
  if (o.recheck) resetMemoryHealth()
  const health = deps.repo ? await deps.repo.health(true) : { configured: false, migrated: null, enabled: false, reason: 'SUPABASE_SERVICE_ROLE_KEY missing or tenant id not a uuid' }
  return {
    ok: true,
    memory: health,
    last24h: health.enabled ? await auditSummary(ctx) : null,
    embeddings: { configured: !!ctx.config.ai.apiKey, model: 'gemini-embedding-001', dimensions: 768 },
    gateway: { spentTokensThisHour: geniGateway.spent(ctx.userId) },
    /** counters of THIS server isolate only: use last24h.usage for totals across the whole app */
    metrics: { scope: 'this_isolate_only' as const, ...metricsSnapshot() },
  }
}
