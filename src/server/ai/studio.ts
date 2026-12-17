import type { GenerateOutcome } from '#/genius/ai/generate'
import type { GenerateWire } from '#/genius/ai/wire'
import { NO_ANSWER_CACHE } from './cache'
import type { CallMetrics } from './gateway'
import type { Principal } from './memoryRepo'
import { afterTurn, buildAiDeps, planTurn, type AiDeps, type TurnPlan } from './pipeline'

/**
 * Studio (Genius) side of the memory layer. Only active when the server has the Supabase service key and the tenant is a
 * real Supabase user id; otherwise `studioRecall` returns null and the Studio request is exactly what it was before.
 * Recalled memory rides in `variable.memory.recalled` (a DATA block), after the static system prompt like all variable data.
 */
export interface StudioMemory {
  deps: AiDeps
  principal: Principal
  plan: TurnPlan
}

export async function studioRecall(o: { env: Record<string, string | undefined>; supabaseUrl: string; tenantId: string; request: string; fetch?: typeof fetch; budgetMs?: number }): Promise<StudioMemory | null> {
  const serviceRoleKey = o.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? ''
  if (!serviceRoleKey || !o.supabaseUrl) return null
  try {
    const { deps, principal } = buildAiDeps({ supabaseUrl: o.supabaseUrl, serviceRoleKey, geminiKey: o.env.GEMINI_API_KEY?.trim() ?? '', userId: o.tenantId, fetch: o.fetch })
    if (!deps.repo) return null
    // Studio answers are structured builds, never served from the answer cache
    const studioDeps: AiDeps = { ...deps, cache: NO_ANSWER_CACHE }
    const plan = await planTurn(studioDeps, principal, o.request, { budgetMs: o.budgetMs ?? 1500 })
    return { deps: studioDeps, principal, plan }
  } catch {
    return null
  }
}

/** the variable with recalled memory added; the client's own memory object is kept as it was */
export function withRecall(variable: GenerateWire['variable'], block: string): GenerateWire['variable'] {
  if (!block) return variable
  const m = variable.memory
  const base = m && typeof m === 'object' && !Array.isArray(m) ? (m as Record<string, unknown>) : m === undefined ? {} : { client: m }
  return { ...variable, memory: { ...base, recalled: block } }
}

export function studioAfter(mem: StudioMemory | null, wire: GenerateWire, out: GenerateOutcome): void {
  if (!mem) return
  const env = out.ok ? (out.envelope as { summary?: unknown }) : undefined
  const metrics: CallMetrics = { model: out.models[out.models.length - 1] ?? 'unknown', latencyMs: out.latencyMs, ttftMs: out.latencyMs, tokensIn: out.usage.inputTokens, tokensOut: out.usage.outputTokens, cacheHit: out.usage.cachedTokens > 0, attempts: out.attempts }
  afterTurn(mem.deps, mem.principal, {
    surface: 'studio',
    conversationRef: `studio:${wire.workspaceId}`,
    message: wire.variable.request,
    answer: typeof env?.summary === 'string' ? env.summary : '',
    plan: mem.plan,
    outcome: out.ok ? 'ok' : 'error',
    metrics,
    hadToolCalls: true,
  })
}
