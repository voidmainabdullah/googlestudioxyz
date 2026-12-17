import { beforeEach, describe, expect, it } from 'vitest'
import { MemoryRepo, memoryRepoFor, principalFromVerifiedUser, resetMemoryHealth } from '#/server/ai/memoryRepo'
import { fakePostgrest, hashEmbed, SB_URL, TENANT_A, TENANT_B, type Call } from './fakePostgrest'

/** every request must name the verified tenant: as a filter (reads/updates/deletes), in the body (inserts) or as p_tenant (RPC) */
function carriesTenant(c: Call, tenant: string): boolean {
  if (c.path.startsWith('rpc/')) return c.body?.p_tenant === tenant && c.body?.p_user === tenant
  if (c.method === 'POST') return (Array.isArray(c.body) ? c.body : [c.body]).every((b: any) => b.tenant_id === tenant && b.user_id === tenant)
  return c.url.searchParams.get('tenant_id') === `eq.${tenant}` && c.url.searchParams.get('user_id') === `eq.${tenant}`
}

async function exerciseEverything(repo: MemoryRepo) {
  const turn = await repo.appendTurn('user', 'We decided to use Zoom for client calls', { conversationRef: 'c1' })
  const fact = await repo.upsertFact({ kind: 'meeting', key: 'provider', text: 'Default meeting provider: Zoom' })
  await repo.upsertSummary({ conversationRef: 'c1', summary: 'Talked about Zoom', turnCount: 2 })
  await repo.upsertSummary({ conversationRef: 'c1', summary: 'Talked about Zoom again', turnCount: 4 })
  const k = await repo.upsertKnowledge({ ref: 'record:Leads:r1', title: 'Leads record', body: 'name: Ada; status: hot', source: 'record' })
  if (turn) await repo.setEmbedding('ai_conversations', turn, hashEmbed('zoom'))
  if (fact) await repo.setEmbedding('ai_facts', fact.id, hashEmbed('zoom'))
  if (k) await repo.softDelete('ai_knowledge', k)
  await repo.deleteKnowledgeRef('record:Leads:r1')
  await repo.listFacts()
  await repo.recentSummaries()
  await repo.recentTurns('c1')
  await repo.hybridSearch('zoom', null)
  await repo.hybridSearch('zoom', hashEmbed('zoom'))
  await repo.cacheStore({ route: 'general_qa', question: 'What is a lead?', questionNorm: 'what is a lead', embedding: hashEmbed('what is a lead'), answer: 'A potential customer.', ttlSeconds: 60 })
  await repo.cacheExact('what is a lead')
  await repo.cacheLookup(hashEmbed('what is a lead'))
  await repo.cacheInvalidate()
  await repo.audit({ surface: 'geni', outcome: 'ok', query: 'hi' })
  await repo.exportAll()
  await repo.forget()
}

beforeEach(() => resetMemoryHealth())

describe('memory repo: tenant isolation', () => {
  it('every single request carries the verified tenant and nothing else', async () => {
    const pg = fakePostgrest()
    const repo = new MemoryRepo({ url: SB_URL, serviceKey: 'service-key', fetch: pg.fetch }, principalFromVerifiedUser({ userId: TENANT_A }))
    await exerciseEverything(repo)
    expect(pg.calls.length).toBeGreaterThan(20)
    for (const c of pg.calls) {
      expect(carriesTenant(c, TENANT_A), `${c.method} ${c.path}`).toBe(true)
      expect(JSON.stringify(c.body ?? {}) + c.url.search).not.toContain(TENANT_B)
    }
  })

  it('caller-supplied tenant ids are overwritten on insert and stripped on update', async () => {
    const pg = fakePostgrest()
    const repo = new MemoryRepo({ url: SB_URL, serviceKey: 'k', fetch: pg.fetch }, principalFromVerifiedUser({ userId: TENANT_A }))
    // a hostile value smuggled through a loosely typed path still cannot change the tenant
    const id = await repo.upsertKnowledge({ ref: 'x', body: 'hello', ...({ tenant_id: TENANT_B, user_id: TENANT_B } as object) } as never)
    expect(pg.rows('ai_knowledge')[0].tenant_id).toBe(TENANT_A)
    await (repo as unknown as { table: (...a: unknown[]) => Promise<unknown> }).table('PATCH', 'ai_knowledge', { id: `eq.${id}`, tenant_id: `eq.${TENANT_B}` }, { body: 'x', tenant_id: TENANT_B })
    const patch = pg.calls.at(-1)!
    expect(patch.url.searchParams.get('tenant_id')).toBe(`eq.${TENANT_A}`)
    expect(patch.body.tenant_id).toBeUndefined()
    expect(pg.rows('ai_knowledge')[0].tenant_id).toBe(TENANT_A)
  })

  it('the principal can only be built from a verified user id and is frozen', () => {
    const p = principalFromVerifiedUser({ userId: TENANT_A })
    expect(p).toEqual({ tenantId: TENANT_A, userId: TENANT_A })
    expect(Object.isFrozen(p)).toBe(true)
  })

  it('one tenant never reads another tenant’s rows', async () => {
    const pg = fakePostgrest()
    const a = new MemoryRepo({ url: SB_URL, serviceKey: 'k', fetch: pg.fetch }, principalFromVerifiedUser({ userId: TENANT_A }))
    const b = new MemoryRepo({ url: SB_URL, serviceKey: 'k', fetch: pg.fetch }, principalFromVerifiedUser({ userId: TENANT_B }))
    await a.upsertFact({ kind: 'fact', key: 'pricing', text: 'Our agreed discount for Acme is 40 percent' })
    expect(await b.listFacts()).toEqual([])
    expect(await b.hybridSearch('discount Acme', hashEmbed('discount Acme'))).toEqual([])
    expect((await a.listFacts()).length).toBe(1)
  })
})

describe('memory repo: graceful degradation', () => {
  it('without a service key or with a non-uuid tenant it is off and sends nothing', async () => {
    const pg = fakePostgrest()
    const noKey = new MemoryRepo({ url: SB_URL, serviceKey: '', fetch: pg.fetch }, principalFromVerifiedUser({ userId: TENANT_A }))
    const badTenant = new MemoryRepo({ url: SB_URL, serviceKey: 'k', fetch: pg.fetch }, principalFromVerifiedUser({ userId: 'e2e_tenant' }))
    for (const r of [noKey, badTenant]) {
      expect(r.enabled).toBe(false)
      await expect(r.listFacts()).resolves.toEqual([])
      await expect(r.forget()).resolves.toBeNull()
      expect((await r.health()).enabled).toBe(false)
    }
    expect(pg.calls).toHaveLength(0)
  })

  it('unmigrated tables switch the feature off after one request, with a health reason, and nothing throws', async () => {
    const pg = fakePostgrest({ missing: true })
    const repo = new MemoryRepo({ url: SB_URL, serviceKey: 'k', fetch: pg.fetch }, principalFromVerifiedUser({ userId: TENANT_A }))
    expect((await repo.health()).migrated).toBeNull()
    const h = await repo.health(true)
    expect(h).toMatchObject({ configured: true, migrated: false, enabled: false })
    expect(h.reason).toMatch(/0300_ai_memory/)
    await expect(exerciseEverything(repo)).resolves.toBeUndefined()
    // only the probe went out: every later call short-circuits while the feature is off
    expect(pg.calls).toHaveLength(1)
  })

  it('network errors and 5xx answers return empty values', async () => {
    const down = new MemoryRepo({ url: SB_URL, serviceKey: 'k', fetch: (async () => { throw new Error('offline') }) as never }, principalFromVerifiedUser({ userId: TENANT_A }))
    await expect(down.hybridSearch('x', null)).resolves.toEqual([])
    const pg = fakePostgrest({ failStatus: 500 })
    const err = new MemoryRepo({ url: SB_URL, serviceKey: 'k', fetch: pg.fetch }, principalFromVerifiedUser({ userId: TENANT_A }))
    await expect(err.appendTurn('user', 'hi')).resolves.toBeNull()
    expect(err.enabled).toBe(true)
  })
})

describe('memory repo: writes', () => {
  it('redacts secrets before storing and refuses secret facts and cache entries', async () => {
    const pg = fakePostgrest()
    const repo = memoryRepoFor({ supabaseUrl: SB_URL, serviceRoleKey: 'k' }, { userId: TENANT_A }, pg.fetch)
    await repo.appendTurn('user', 'Hello. My password is hunter2. Call Ada tomorrow.')
    const stored = pg.rows('ai_conversations')[0]
    expect(stored.content).not.toContain('hunter2')
    expect(stored.content).toContain('Call Ada tomorrow')
    expect(stored.provenance.redacted).toBe(true)
    expect(await repo.upsertFact({ kind: 'fact', key: 'api', text: 'my api key is sk_live_ABCDEFGH12345678' })).toBeNull()
    expect(await repo.cacheStore({ route: 'general_qa', question: 'token?', questionNorm: 'token', embedding: null, answer: 'Bearer eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0', ttlSeconds: 60 })).toBe(false)
  })

  it('facts are versioned: the same text bumps nothing, a new text bumps the version', async () => {
    const pg = fakePostgrest()
    const repo = memoryRepoFor({ supabaseUrl: SB_URL, serviceRoleKey: 'k' }, { userId: TENANT_A }, pg.fetch)
    const a = await repo.upsertFact({ kind: 'tone', key: 'email tone', text: 'Email tone: formal' })
    const b = await repo.upsertFact({ kind: 'tone', key: 'email tone', text: 'Email tone: formal' })
    const c = await repo.upsertFact({ kind: 'tone', key: 'email tone', text: 'Email tone: friendly' })
    expect(a).toMatchObject({ version: 1, changed: true })
    expect(b).toMatchObject({ version: 1, changed: false })
    expect(c).toMatchObject({ version: 2, changed: true })
  })

  it('forget purges every table for the tenant only', async () => {
    const pg = fakePostgrest()
    const a = memoryRepoFor({ supabaseUrl: SB_URL, serviceRoleKey: 'k' }, { userId: TENANT_A }, pg.fetch)
    const b = memoryRepoFor({ supabaseUrl: SB_URL, serviceRoleKey: 'k' }, { userId: TENANT_B }, pg.fetch)
    await a.appendTurn('user', 'hello from a')
    await b.appendTurn('user', 'hello from b')
    await a.upsertFact({ kind: 'fact', key: 'k', text: 'a fact' })
    expect(await a.forget()).toMatchObject({ conversations: 1, facts: 1 })
    expect(pg.rows('ai_conversations').map((r) => r.content)).toEqual(['hello from b'])
  })
})