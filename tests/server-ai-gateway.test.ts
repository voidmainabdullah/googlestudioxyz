import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushBackground, runInBackground, setWaitUntil } from '#/server/ai/background'
import { AiGateway, auditInBackground, instrumentedFetch } from '#/server/ai/gateway'
import { MemoryRepo, principalFromVerifiedUser } from '#/server/ai/memoryRepo'
import { metricsSnapshot, recordStage, resetMetrics, timed } from '#/server/ai/metrics'
import { composeSystem, staticPrefixOf, VARIABLE_MARKER } from '#/server/ai/prompt'
import { compactContext } from '#/server/ai/gemini'
import { DATA_SYSTEM_PROMPT as SYSTEM_PROMPT } from '#/server/genius/assistant'
import { fakePostgrest, SB_URL, TENANT_A, TENANT_B } from './fakePostgrest'

afterEach(() => {
  setWaitUntil(undefined)
  resetMetrics()
})

describe('static prompt prefix (prefix caching)', () => {
  it('is byte-identical across tenants and requests; all variable content comes after it', () => {
    const a = composeSystem(SYSTEM_PROMPT, [`Workspace context (structure only): ${compactContext({ workspaceName: 'Acme', modules: [{ id: 'm1', name: 'Leads', fields: [] }] })}`, '<<<DATA name="memory" trust="untrusted">>>\n[1] Email tone: formal\n<<<END DATA name="memory">>>'])
    const b = composeSystem(SYSTEM_PROMPT, ['Workspace context: not provided.'])
    const c = composeSystem(SYSTEM_PROMPT, [])
    expect(staticPrefixOf(a)).toBe(SYSTEM_PROMPT)
    expect(staticPrefixOf(b)).toBe(SYSTEM_PROMPT)
    expect(c).toBe(SYSTEM_PROMPT)
    expect(a.startsWith(SYSTEM_PROMPT + VARIABLE_MARKER)).toBe(true)
    expect(new TextEncoder().encode(staticPrefixOf(a))).toEqual(new TextEncoder().encode(staticPrefixOf(b)))
    // nothing tenant-specific may live in the static part
    expect(SYSTEM_PROMPT).not.toMatch(/Acme|Leads|\d{4}-\d{2}-\d{2}|[0-9a-f]{8}-[0-9a-f]{4}/)
    expect(SYSTEM_PROMPT).toContain('<<<DATA')
  })
})

describe('AI gateway', () => {
  it('rate limits per tenant', () => {
    const now = 0
    const g = new AiGateway({ requestsPerMinute: 2, tokensPerHour: 1e9 }, () => now)
    expect(g.admit(TENANT_A).ok).toBe(true)
    expect(g.admit(TENANT_A).ok).toBe(true)
    expect(g.admit(TENANT_A)).toMatchObject({ ok: false, code: 'rate_limited' })
    expect(g.admit(TENANT_B).ok).toBe(true)
  })

  it('enforces a rolling token budget per tenant', () => {
    let now = 0
    const g = new AiGateway({ requestsPerMinute: 1000, tokensPerHour: 1000 }, () => now)
    g.charge(TENANT_A, 900)
    expect(g.admit(TENANT_A, 200)).toMatchObject({ ok: false, code: 'budget_exhausted' })
    expect(g.admit(TENANT_B, 200).ok).toBe(true)
    now = 3_600_001
    expect(g.admit(TENANT_A, 200).ok).toBe(true)
  })

  it('measures the model that actually answered, TTFT, latency and tokens, and charges the budget', async () => {
    const g = new AiGateway()
    const base = vi.fn(async (url: string) => (url.includes('busy-model') ? new Response('{}', { status: 503 }) : new Response('{}', { status: 200 }))) as unknown as typeof fetch
    const { result, metrics } = await g.call(
      { tenantId: TENANT_A, model: 'busy-model', promptText: 'x'.repeat(400) },
      async (f) => {
        await f('https://g/v1beta/models/busy-model:generateContent', {})
        await f('https://g/v1beta/models/gemini-3-flash-preview:streamGenerateContent?alt=sse', {})
        return { content: 'y'.repeat(40) }
      },
      (r) => r.content,
      base,
    )
    expect(result.content).toHaveLength(40)
    expect(metrics).toMatchObject({ model: 'gemini-3-flash-preview', tokensIn: 100, tokensOut: 10, attempts: 2, cacheHit: false })
    expect(metrics.ttftMs).toBeLessThanOrEqual(metrics.latencyMs)
    expect(g.spent(TENANT_A)).toBe(110)
    expect(metricsSnapshot().models['gemini-3-flash-preview']).toBe(1)
  })

  it('records failures and rethrows', async () => {
    const g = new AiGateway()
    await expect(g.call({ tenantId: TENANT_A, model: 'm', promptText: 'abcd' }, async () => { throw new Error('boom') }, () => '')).rejects.toThrow('boom')
    expect(metricsSnapshot().counters['gateway.errors']).toBe(1)
  })

  it('instrumentedFetch ignores failed responses', async () => {
    const inst = instrumentedFetch((async () => new Response('', { status: 500 })) as never)
    await inst.fetch('https://g/v1beta/models/x:generateContent')
    expect(inst.stats).toEqual({ attempts: 1 })
  })

  it('writes the audit row in the background, scoped to the verified tenant', async () => {
    const pg = fakePostgrest()
    const repo = new MemoryRepo({ url: SB_URL, serviceKey: 'k', fetch: pg.fetch }, principalFromVerifiedUser({ userId: TENANT_A }))
    const handed: Promise<unknown>[] = []
    setWaitUntil((p) => handed.push(p))
    auditInBackground(repo, { surface: 'geni', outcome: 'ok', query: 'show my leads', latencyMs: 12.4, flags: ['override'] })
    expect(handed).toHaveLength(1)
    await flushBackground()
    expect(pg.rows('ai_audit_log')[0]).toMatchObject({ tenant_id: TENANT_A, user_id: TENANT_A, latency_ms: 12, flags: ['override'] })
    auditInBackground(null, { surface: 'geni', outcome: 'ok' })
  })
})

describe('background tasks and metrics', () => {
  it('never throws into the caller and never blocks it', async () => {
    setWaitUntil(null)
    let done = false
    runInBackground('slow', async () => { await new Promise((r) => setTimeout(r, 20)); done = true })
    runInBackground('bad', async () => { throw new Error('ignored') })
    expect(done).toBe(false)
    await flushBackground()
    expect(done).toBe(true)
  })

  it('aggregates stage timings', async () => {
    recordStage('embed', 10)
    recordStage('embed', 30)
    const into: Record<string, number> = {}
    await timed('rerank', async () => 1, into)
    const s = metricsSnapshot().stages
    expect(s.find((x) => x.stage === 'embed')).toMatchObject({ count: 2, avgMs: 20, p95Ms: 30 })
    expect(into).toHaveProperty('rerank')
  })
})
