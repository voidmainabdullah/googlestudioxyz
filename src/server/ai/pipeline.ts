import { learnFacts } from '#/genius/ai/user-memory'
import { runInBackground } from './background'
import { SemanticCache, getWorkingMemory, invalidateTenant, forgetCache, setWorkingMemory, type AnswerCache, type CacheLookup } from './cache'
import { makeEmbedder, type Embedder } from './embeddings'
import { auditInBackground, type CallMetrics } from './gateway'
import { MemoryRepo, principalFromVerifiedUser, type AuditEntry, type Principal } from './memoryRepo'
import { count, timed } from './metrics'
import { retrieve, type RetrievalResult } from './retrieval'
import type { Reranker } from './reranker'
import { classifyIntent, CACHEABLE_ROUTES, type RouteDecision, type RouterContext } from './router'
import { clipText } from './text'

/**
 * The memory/retrieval layer as Geni and Studio use it:
 *   planTurn   route -> exact answer cache -> retrieval (facts or full funnel) -> semantic answer cache   (before the model)
 *   afterTurn  store turns, learn facts, refresh the summary, embed everything, cache the answer, audit (background only)
 *   indexRecordChange / warmWorkingMemory / forgetEverything for record writes, prefetch and right to forget.
 * Nothing here throws into the caller's request: every failure means "no memory this time".
 */
export interface AiDeps {
  repo: MemoryRepo | null
  embed: Embedder | null
  cache: AnswerCache
  reranker?: Reranker
}

export function buildAiDeps(o: { supabaseUrl?: string; serviceRoleKey?: string; geminiKey?: string; userId: string; fetch?: typeof fetch }): { deps: AiDeps; principal: Principal } {
  const principal = principalFromVerifiedUser({ userId: o.userId })
  const repo = o.supabaseUrl ? new MemoryRepo({ url: o.supabaseUrl, serviceKey: o.serviceRoleKey ?? '', fetch: o.fetch }, principal) : null
  const usable = repo?.configured ? repo : null
  return { principal, deps: { repo: usable, embed: makeEmbedder({ apiKey: o.geminiKey ?? '', fetch: o.fetch, timeoutMs: 1500 }), cache: new SemanticCache(usable) } }
}

export interface TurnPlan {
  decision: RouteDecision
  /** an answer from the semantic cache: the model is not called */
  cached: CacheLookup | null
  /** DATA block(s) to append after the static system prompt ('' when none) */
  memoryBlock: string
  retrieval: RetrievalResult | null
  flags: string[]
  stageMs: Record<string, number>
}

const withBudget = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))])

export async function planTurn(deps: AiDeps, p: Principal, message: string, ctx: RouterContext & { budgetMs?: number } = {}): Promise<TurnPlan> {
  const stageMs: Record<string, number> = {}
  const t0 = Date.now()
  const decision = classifyIntent(message, ctx)
  stageMs.route = Date.now() - t0
  count(`route.${decision.route}`)
  const base: TurnPlan = { decision, cached: null, memoryBlock: '', retrieval: null, flags: [], stageMs }
  try {
    if (decision.stages.cache) {
      const exact = await timed('cache_exact', () => deps.cache.lookup(p, decision.route, message, null), stageMs)
      if (exact) return { ...base, cached: exact }
    }
    if (decision.stages.retrieval === 'none') return base
    // semantic stages only make sense with somewhere to search: the durable repo or a warm working memory
    const embed = deps.repo?.enabled ? deps.embed : null
    if (!deps.repo?.enabled && !getWorkingMemory(p)) return base
    const empty: RetrievalResult = { passages: [], ids: [], flags: [], embedding: null, semantic: false, stageMs: {}, block: '' }
    const r = await withBudget(retrieve({ repo: deps.repo, embed, reranker: deps.reranker }, p, message, { mode: decision.stages.retrieval }), ctx.budgetMs ?? 2500, empty)
    Object.assign(stageMs, r.stageMs)
    if (r === empty) count('retrieval.timeout')
    let cached: CacheLookup | null = null
    if (decision.stages.cache && r.embedding) cached = await timed('cache_semantic', () => deps.cache.lookup(p, decision.route, message, r.embedding), stageMs)
    return { ...base, cached, retrieval: r, memoryBlock: r.block, flags: r.flags }
  } catch (e) {
    console.warn('[ai-pipeline] plan degraded:', e instanceof Error ? e.message : e)
    return base
  }
}

export interface TurnRecord {
  surface: 'geni' | 'studio'
  conversationRef?: string
  message: string
  answer: string
  plan: TurnPlan
  outcome: AuditEntry['outcome']
  metrics?: CallMetrics
  /** the answer proposed tool calls: it is an action plan, never cached */
  hadToolCalls?: boolean
  /** module names, for learning the person's aliases */
  modules?: { name: string }[]
}

const LEARNED_KINDS = new Set(['fact', 'meeting', 'timezone', 'tone', 'alias', 'preference'])

/** Everything after the reply, in the background. */
export function afterTurn(deps: AiDeps, p: Principal, t: TurnRecord): void {
  const route = t.plan.decision.route
  // working-memory answer cache right away (cheap, in-isolate); durable writes later
  const cacheable = t.surface === 'geni' && t.outcome === 'ok' && !t.hadToolCalls && CACHEABLE_ROUTES.has(route) && !t.plan.flags.length
  if (cacheable) deps.cache.storeLocal(p, route, t.message, t.answer, t.plan.retrieval?.embedding ?? null)
  auditInBackground(deps.repo, {
    surface: t.surface,
    route,
    query: t.message,
    retrievedIds: t.plan.retrieval?.ids ?? [],
    model: t.metrics?.model ?? (t.plan.cached ? 'cache' : undefined),
    latencyMs: t.metrics?.latencyMs,
    ttftMs: t.metrics?.ttftMs,
    stageMs: t.plan.stageMs,
    tokensIn: t.metrics?.tokensIn,
    tokensOut: t.metrics?.tokensOut,
    cacheHit: !!t.plan.cached,
    outcome: t.outcome,
    flags: t.plan.flags,
    provenance: { conversation: t.conversationRef ?? null, semantic: t.plan.retrieval?.semantic ?? false, cacheLayer: t.plan.cached?.layer ?? null },
  })
  const repo = deps.repo
  if (!repo?.enabled || t.outcome === 'error' || t.outcome === 'blocked') return
  runInBackground('index-turn', async () => {
    const prov = { surface: t.surface, conversation: t.conversationRef ?? null, route }
    const [uid, aid] = await Promise.all([
      repo.appendTurn('user', t.message, { conversationRef: t.conversationRef, provenance: prov }),
      t.answer.trim() ? repo.appendTurn('assistant', t.answer, { conversationRef: t.conversationRef, provenance: { ...prov, model: t.metrics?.model ?? null } }) : Promise.resolve(null),
    ])
    let changed = false
    for (const f of learnFacts({ request: t.message, modules: [], allModules: t.modules }).filter((x) => LEARNED_KINDS.has(x.kind))) {
      const r = await repo.upsertFact({ kind: f.kind, key: f.key, text: f.text, source: t.surface === 'studio' ? 'studio' : 'conversation', confidence: f.kind === 'fact' ? 0.8 : 0.6, provenance: { ...prov, turn: uid } })
      if (r?.changed) {
        changed = true
        const v = deps.embed ? await deps.embed(f.text, 'RETRIEVAL_DOCUMENT') : null
        if (v) await repo.setEmbedding('ai_facts', r.id, v)
      }
    }
    // a changed fact makes cached answers stale
    if (changed) {
      invalidateTenant(p)
      await repo.cacheInvalidate()
    }
    if (deps.embed) {
      for (const [id, text] of [[uid, t.message], [aid, t.answer]] as const) {
        if (!id) continue
        const v = await deps.embed(text, 'RETRIEVAL_DOCUMENT')
        if (v) await repo.setEmbedding('ai_conversations', id, v)
      }
    }
    if (t.conversationRef) await refreshSummary(deps, repo, t.conversationRef)
    if (cacheable && !changed) await deps.cache.storeDurable(route, t.message, t.answer, t.plan.retrieval?.embedding ?? null)
  })
}

/** An extractive rolling summary of one conversation (no extra model call): its latest turns, clipped. */
async function refreshSummary(deps: AiDeps, repo: MemoryRepo, conversationRef: string) {
  const turns = (await repo.recentTurns(conversationRef, 10)).reverse()
  if (turns.length < 2) return
  const lines = turns.map((x) => `${x.role === 'user' ? 'User' : 'Assistant'}: ${clipText(x.content.replace(/\s+/g, ' '), 220)}`)
  const summary = clipText(`Conversation so far (latest ${turns.length} turns). ${lines.join(' ')}`, 2000)
  const id = await repo.upsertSummary({ conversationRef, summary, turnCount: turns.length })
  if (id && deps.embed) {
    const v = await deps.embed(summary, 'RETRIEVAL_DOCUMENT')
    if (v) await repo.setEmbedding('ai_summaries', id, v)
  }
}

export interface RecordChange {
  kind: 'create' | 'update' | 'delete'
  module: string
  recordId?: string
  values?: Record<string, unknown>
}

/** A CRM record was written (reported by the browser): drop stale caches now, re-index the record snippet in the background. */
export function indexRecordChange(deps: AiDeps, p: Principal, c: RecordChange): void {
  invalidateTenant(p)
  const repo = deps.repo
  if (!repo?.enabled) return
  runInBackground('index-record', async () => {
    await repo.cacheInvalidate()
    if (!c.recordId) return
    const ref = `record:${c.module.slice(0, 80)}:${c.recordId.slice(0, 80)}`
    if (c.kind === 'delete') {
      await repo.deleteKnowledgeRef(ref)
      return
    }
    const body = Object.entries(c.values ?? {})
      .filter(([, v]) => v !== null && v !== '' && typeof v !== 'object')
      .slice(0, 20)
      .map(([k, v]) => `${clipText(k, 40)}: ${clipText(String(v), 120)}`)
      .join('; ')
    if (!body) return
    const id = await repo.upsertKnowledge({ ref, title: `${c.module} record`, body, source: 'record' })
    if (id && deps.embed) {
      const v = await deps.embed(`${c.module}: ${body}`, 'RETRIEVAL_DOCUMENT')
      if (v) await repo.setEmbedding('ai_knowledge', id, v)
    }
  })
}

/** Prefetch: load the user's facts and recent summaries into the isolate's working memory. */
export async function warmWorkingMemory(deps: AiDeps, p: Principal, workspace?: string): Promise<{ facts: number; summaries: number; enabled: boolean }> {
  const repo = deps.repo?.enabled ? deps.repo : null
  const [facts, summaries] = repo ? await Promise.all([repo.listFacts(30), repo.recentSummaries(3)]) : [[], []]
  setWorkingMemory(p, {
    facts: facts.map((f) => ({ id: f.id, text: f.text, at: f.updated_at })),
    summaries: summaries.map((s) => ({ id: s.id, text: s.summary, at: s.updated_at })),
    workspace: workspace ? clipText(workspace, 2000) : undefined,
    warmedAt: new Date().toISOString(),
  })
  return { facts: facts.length, summaries: summaries.length, enabled: !!repo }
}

/** Right to forget: hard purge in Postgres (ai_forget) and every cache layer of this tenant/user. */
export async function forgetEverything(deps: AiDeps, p: Principal): Promise<{ purged: Record<string, number> | null }> {
  const purged = deps.repo?.enabled ? await deps.repo.forget() : null
  await forgetCache(p, null)
  return { purged }
}
