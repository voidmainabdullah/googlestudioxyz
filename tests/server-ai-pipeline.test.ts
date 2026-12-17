import { beforeEach, describe, expect, it, vi } from 'vitest'
import { aiHealth, handleMemory, handlePrefetch, summarizeAudit } from '#/server/ai/api'
import { flushBackground, setWaitUntil } from '#/server/ai/background'
import { getWorkingMemory, resetAiCaches, toolCacheGet, toolCacheSet } from '#/server/ai/cache'
import { directLookup, formatServerResult } from '#/server/ai/direct'
import { resetMemoryHealth } from '#/server/ai/memoryRepo'
import { afterTurn, buildAiDeps, forgetEverything, indexRecordChange, planTurn, warmWorkingMemory } from '#/server/ai/pipeline'
import { classifyIntent } from '#/server/ai/router'
import { studioRecall, withRecall } from '#/server/ai/studio'
import { generateHandler, resetServerLimiter } from '#/genius/server/handlers'
import type { LLMProvider } from '#/genius/ai/provider'
import type { Ctx } from '#/server/context'
import { ctxFor, FakeDb, OWNER_ID } from './fakeSupabase'
import { fakePostgrest, hashEmbed, SB_URL, TENANT_A } from './fakePostgrest'

/** a fetch that answers PostgREST from the fake and Gemini embeddings from the hash embedder */
function world() {
  const pg = fakePostgrest()
  const embedCalls: string[] = []
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes(':embedContent')) {
      const text = JSON.parse(String(init?.body)).content.parts[0].text as string
      embedCalls.push(text)
      return new Response(JSON.stringify({ embedding: { values: hashEmbed(text) } }), { status: 200 })
    }
    return pg.fetch(input, init)
  }) as unknown as typeof fetch
  const { deps, principal } = buildAiDeps({ supabaseUrl: SB_URL, serviceRoleKey: 'service', geminiKey: 'gem', userId: TENANT_A, fetch: f })
  return { pg, f, deps, principal, embedCalls }
}

beforeEach(() => {
  resetAiCaches()
  resetMemoryHealth()
  setWaitUntil(null)
  resetServerLimiter()
})

describe('planTurn', () => {
  it('a CRM lookup runs no cache, no retrieval and no embedding', async () => {
    const w = world()
    const plan = await planTurn(w.deps, w.principal, 'show my leads', { modules: [{ name: 'Leads' }] })
    expect(plan.decision.route).toBe('crm_lookup')
    expect(plan.memoryBlock).toBe('')
    expect(w.f).not.toHaveBeenCalled()
    expect(directLookup(plan.decision)?.call).toEqual({ name: 'list_records', arguments: JSON.stringify({ module: 'Leads', limit: 10 }) })
  })

  it('memory recall retrieves earlier facts into a DATA block', async () => {
    const w = world()
    await w.deps.repo!.upsertFact({ kind: 'fact', key: 'pricing', text: 'We decided the Acme price is 40 dollars per seat' })
    const plan = await planTurn(w.deps, w.principal, 'remind me what we decided about the Acme price')
    expect(plan.decision.route).toBe('memory_recall')
    expect(plan.memoryBlock).toContain('40 dollars per seat')
    expect(plan.retrieval?.semantic).toBe(true)
    expect(plan.stageMs).toHaveProperty('route')
  })

  it('an action gets the user’s preferences only, without embedding', async () => {
    const w = world()
    await w.deps.repo!.upsertFact({ kind: 'tone', key: 'email tone', text: 'Email tone: friendly' })
    const plan = await planTurn(w.deps, w.principal, 'send an email to Ali about the invoice in my usual tone')
    expect(plan.decision.route).toBe('crm_action')
    expect(plan.memoryBlock).toContain('Email tone: friendly')
    expect(w.embedCalls).toHaveLength(0)
  })

  it('serves a repeated general question from the cache without retrieval', async () => {
    const w = world()
    const first = await planTurn(w.deps, w.principal, 'What is a sales pipeline?')
    afterTurn(w.deps, w.principal, { surface: 'geni', message: 'What is a sales pipeline?', answer: 'The stages a deal moves through.', plan: first, outcome: 'ok' })
    await flushBackground()
    const callsBefore = (w.f as unknown as { mock: { calls: unknown[] } }).mock.calls.length
    const second = await planTurn(w.deps, w.principal, 'what is a sales pipeline')
    expect(second.cached).toMatchObject({ layer: 'lru_exact', answer: 'The stages a deal moves through.' })
    expect(second.retrieval).toBeNull()
    expect((w.f as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(callsBefore)
    await flushBackground()
  })

  it('degrades to "no memory" when the tables are not migrated', async () => {
    const pg = fakePostgrest({ missing: true })
    const { deps, principal } = buildAiDeps({ supabaseUrl: SB_URL, serviceRoleKey: 's', geminiKey: '', userId: TENANT_A, fetch: pg.fetch })
    const plan = await planTurn(deps, principal, 'remind me what we decided')
    expect(plan.memoryBlock).toBe('')
    expect(plan.decision.route).toBe('memory_recall')
  })
})

describe('afterTurn (background indexing)', () => {
  it('stores both turns, learns facts, embeds everything, refreshes the summary and audits', async () => {
    const w = world()
    const plan = await planTurn(w.deps, w.principal, 'Remember that Acme renews in March. My timezone is Asia/Karachi')
    afterTurn(w.deps, w.principal, { surface: 'geni', conversationRef: 'conv-1', message: 'Remember that Acme renews in March. My timezone is Asia/Karachi', answer: 'Noted.', plan, outcome: 'ok' })
    await flushBackground()
    const turns = w.pg.rows('ai_conversations')
    expect(turns.map((t) => t.role).sort()).toEqual(['assistant', 'user'])
    expect(turns.every((t) => Array.isArray(t.embedding))).toBe(true)
    const facts = w.pg.rows('ai_facts').map((f) => f.text)
    expect(facts).toEqual(expect.arrayContaining(['Acme renews in March', 'Timezone: Asia/Karachi']))
    expect(w.pg.rows('ai_facts').every((f) => Array.isArray(f.embedding))).toBe(true)
    expect(w.pg.rows('ai_summaries')[0].summary).toContain('Acme renews in March')
    expect(w.pg.rows('ai_audit_log')[0]).toMatchObject({ route: plan.decision.route, outcome: 'ok', tenant_id: TENANT_A })
  })

  it('never caches action plans or CRM answers', async () => {
    const w = world()
    const plan = await planTurn(w.deps, w.principal, 'What is a lead?')
    afterTurn(w.deps, w.principal, { surface: 'geni', message: 'What is a lead?', answer: 'I will list them', plan, outcome: 'ok', hadToolCalls: true })
    const look = await planTurn(w.deps, w.principal, 'show my leads', { modules: [{ name: 'Leads' }] })
    afterTurn(w.deps, w.principal, { surface: 'geni', message: 'show my leads', answer: 'Here are the latest 10 records', plan: look, outcome: 'direct' })
    await flushBackground()
    expect(w.pg.rows('ai_qa_cache')).toHaveLength(0)
    expect((await planTurn(w.deps, w.principal, 'What is a lead?')).cached).toBeNull()
  })

  it('a failed turn is audited but not stored', async () => {
    const w = world()
    const plan = await planTurn(w.deps, w.principal, 'hello there friend, explain churn')
    afterTurn(w.deps, w.principal, { surface: 'geni', message: 'explain churn', answer: '', plan, outcome: 'error' })
    await flushBackground()
    expect(w.pg.rows('ai_conversations')).toHaveLength(0)
    expect(w.pg.rows('ai_audit_log')[0].outcome).toBe('error')
  })
})

describe('record indexing, prefetch and forget', () => {
  it('indexes a written record, removes a deleted one, and drops stale caches immediately', async () => {
    const w = world()
    toolCacheSet(TENANT_A, 'list_files', {}, [1])
    indexRecordChange(w.deps, w.principal, { kind: 'create', module: 'Leads', recordId: 'r1', values: { name: 'Ada', status: 'hot', nested: { x: 1 } } })
    expect(toolCacheGet(TENANT_A, 'list_files', {})).toBeUndefined()
    await flushBackground()
    const k = w.pg.rows('ai_knowledge')[0]
    expect(k).toMatchObject({ ref: 'record:Leads:r1', body: 'name: Ada; status: hot', source: 'record' })
    expect(Array.isArray(k.embedding)).toBe(true)
    indexRecordChange(w.deps, w.principal, { kind: 'delete', module: 'Leads', recordId: 'r1' })
    await flushBackground()
    expect(w.pg.rows('ai_knowledge')[0].deleted_at).toBeTruthy()
  })

  it('warms working memory and forgets everything', async () => {
    const w = world()
    await w.deps.repo!.upsertFact({ kind: 'tone', key: 'email tone', text: 'Email tone: formal' })
    expect(await warmWorkingMemory(w.deps, w.principal, 'Acme CRM: Leads, Deals')).toMatchObject({ facts: 1, enabled: true })
    expect(getWorkingMemory(w.principal)?.facts[0].text).toBe('Email tone: formal')
    const r = await forgetEverything(w.deps, w.principal)
    expect(r.purged).toMatchObject({ facts: 1 })
    expect(getWorkingMemory(w.principal)).toBeUndefined()
    expect(w.pg.rows('ai_facts')).toHaveLength(0)
  })
})

describe('direct lookups', () => {
  it('phrase server results from the real values only', () => {
    expect(formatServerResult('get_credit_balance', { available: 12, reserved: 3 })).toBe('You have 12 credits available (3 reserved for tasks in progress).')
    expect(formatServerResult('get_storage_usage', { used_bytes: 1024 * 1024, limit_bytes: 1024 ** 3 })).toBe('You are using 1.0 MB of 1.0 GB (1023 MB left).')
    expect(formatServerResult('list_files', [])).toBe('You have not uploaded any files yet.')
    expect(formatServerResult('list_files', [{ name: 'a.pdf' }])).toBe('You have 1 file: “a.pdf”.')
    expect(formatServerResult('get_credit_balance', null)).toBeNull()
    expect(directLookup(classifyIntent('what is churn?'))).toBeNull()
  })
})

describe('API handlers', () => {
  const ctx = (userId = TENANT_A, db = new FakeDb()): Ctx => ({ ...ctxFor(db, userId), config: { supabaseUrl: SB_URL, serviceRoleKey: 'service', anonKey: 'anon', ai: { apiKey: 'gem', model: 'm' }, ownerEmails: [] } as unknown as Ctx['config'] })

  it('prefetch warms silently and is rate limited without an error', async () => {
    const w = world()
    const c = ctx('cccccccc-3333-4333-8333-333333333333')
    const r = await handlePrefetch(c, { surface: 'geni' }, w.f)
    expect(r).toMatchObject({ ok: true, warmed: true })
    await handlePrefetch(c, { surface: 'geni' }, w.f)
    await handlePrefetch(c, { surface: 'geni' }, w.f)
    expect(await handlePrefetch(c, { surface: 'geni' }, w.f)).toMatchObject({ ok: true, warmed: false, reason: 'rate_limited' })
  })

  it('list / export / forget act on the caller’s own memory only', async () => {
    const w = world()
    await w.deps.repo!.upsertFact({ kind: 'fact', key: 'k', text: 'Acme renews in March' })
    const c = ctx()
    expect(await handleMemory(c, { action: 'list' }, w.f)).toMatchObject({ ok: true, enabled: true, facts: [{ text: 'Acme renews in March' }] })
    const exp = (await handleMemory(c, { action: 'export' }, w.f)) as { data: { facts: unknown[] } }
    expect(exp.data.facts).toHaveLength(1)
    expect(await handleMemory(c, { action: 'forget', confirm: true }, w.f)).toMatchObject({ ok: true, purged: { facts: 1 }, cachesCleared: true })
    expect(w.pg.calls.every((call) => !JSON.stringify(call.body ?? {}).includes('dddddddd'))).toBe(true)
  })

  it('works (empty, enabled=false) before the migration', async () => {
    const pg = fakePostgrest({ missing: true })
    expect(await handleMemory(ctx('eeeeeeee-5555-4555-8555-555555555555'), { action: 'list' }, pg.fetch)).toMatchObject({ ok: true, enabled: false, facts: [] })
  })

  it('the AI health view is owner-only', async () => {
    const w = world()
    const db = new FakeDb()
    db.tables.user_roles = [{ user_id: OWNER_ID, role: 'owner' }]
    await expect(aiHealth(ctx(TENANT_A, db), {}, w.f)).rejects.toMatchObject({ status: 403 })
    const h = await aiHealth(ctx(OWNER_ID, db), {}, w.f)
    expect(h).toMatchObject({ ok: true, embeddings: { model: 'gemini-embedding-001', dimensions: 768 } })
    expect(h.metrics).toHaveProperty('stages')
  })

  it('summarises the audit log', () => {
    const s = summarizeAudit([
      { route: 'general_qa', latency_ms: 100, cache_hit: true, outcome: 'cached', stage_ms: { embed: 10 }, flags: [] },
      { route: 'crm_lookup', latency_ms: 300, cache_hit: false, outcome: 'direct', stage_ms: { embed: 30 }, flags: ['override'] },
    ])
    expect(s).toMatchObject({ requests: 2, cacheHitRate: 0.5, avgLatencyMs: 200, avgStageMs: { embed: 20 }, injectionFlags: 1, byRoute: { general_qa: 1, crm_lookup: 1 } })
  })
})

describe('Studio operate path', () => {
  it('without a service key Studio is unchanged', async () => {
    expect(await studioRecall({ env: {}, supabaseUrl: SB_URL, tenantId: TENANT_A, request: 'x' })).toBeNull()
    expect(await studioRecall({ env: { SUPABASE_SERVICE_ROLE_KEY: 's' }, supabaseUrl: SB_URL, tenantId: 'e2e_tenant', request: 'x' })).toBeNull()
    expect(withRecall({ request: 'x' }, '')).toEqual({ request: 'x' })
    expect(withRecall({ request: 'x', memory: { decisions: [] } }, 'BLOCK').memory).toEqual({ decisions: [], recalled: 'BLOCK' })
    expect(withRecall({ request: 'x', memory: 'raw' }, 'BLOCK').memory).toEqual({ client: 'raw', recalled: 'BLOCK' })
  })

  it('recalled preferences reach the Studio model, and the request is indexed afterwards', async () => {
    const w = world()
    await w.deps.repo!.upsertFact({ kind: 'tone', key: 'email tone', text: 'Email tone: formal' })
    const auth = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => (String(input).endsWith('/auth/v1/user') ? new Response(JSON.stringify({ id: TENANT_A }), { status: 200 }) : w.f(input, init))) as unknown as typeof fetch
    const seen: unknown[] = []
    const provider: LLMProvider = { name: 'mock', generate: async (r) => (seen.push(r), { json: { status: 'ok', summary: 'Added a follow-up email step', assumptions: [], questions: [], patch: { ops: [] } }, usage: { inputTokens: 10, outputTokens: 2, cachedTokens: 0 }, model: r.model, latencyMs: 1, attempts: 1, finishReason: 'stop', structuredMode: 'strict' as const }) }
    const out = await generateHandler(
      { env: { GEMINI_API_KEY: 'gem', SUPABASE_SERVICE_ROLE_KEY: 'service' }, supabase: { url: SB_URL, key: 'anon' }, fetch: auth, provider },
      'aaaaaaaa.bbbbbbbb.cccccccc',
      { workspaceId: 'ws_1', correlationId: 'cor_mem_1', operation: 'modify', kind: 'patch', mode: 'generate', tier: 'fast', variable: { request: 'add an email step to send a follow up in my usual tone' } },
    )
    expect(out.ok).toBe(true)
    expect(JSON.stringify(seen)).toContain('Email tone: formal')
    await flushBackground()
    expect(w.pg.rows('ai_conversations').some((t) => t.content.includes('follow up') && t.provenance.surface === 'studio')).toBe(true)
    expect(w.pg.rows('ai_audit_log').some((a) => a.surface === 'studio')).toBe(true)
  })
})
