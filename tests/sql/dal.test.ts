import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CrmRepository } from '#/server/crm/repository'
import { drainOutbox, isSafeWebhookUrl } from '#/server/crm/outbox'
import { CrmBody, handleCrm, runWrites } from '#/server/crm/service'
import { ApiError } from '#/server/http'
import { createTestDb, rpcClient, type TestDb } from './harness'

/** The server data access layer (src/server/crm) running against the real migrations on PGlite. */
describe('CRM data access layer against Postgres', () => {
  let db: TestDb
  let alice: string, bob: string, eve: string
  let A: CrmRepository, B: CrmRepository, E: CrmRepository
  let ws: string

  const catchApi = async (p: Promise<unknown>) => {
    try {
      await p
    } catch (e) {
      if (e instanceof ApiError) return e
      throw e
    }
    throw new Error('expected an ApiError')
  }

  beforeAll(async () => {
    db = await createTestDb()
    alice = await db.addUser('alice@example.com')
    bob = await db.addUser('bob@example.com')
    eve = await db.addUser('eve@example.com')
    A = new CrmRepository(rpcClient(db, { user: alice }))
    B = new CrmRepository(rpcClient(db, { user: bob }))
    E = new CrmRepository(rpcClient(db, { user: eve }))
    ws = await A.ensurePersonalWorkspace('ws_a', 'Home')
    await A.upsertModule(ws, { id: 'leads', name: 'Leads', fields: [{ id: 'name', label: 'Name', type: 'shortText', required: true }, { id: 'value', label: 'Value', type: 'number' }, { id: 'notes', label: 'Notes', type: 'longText' }] }, null)
  }, 120_000)
  afterAll(async () => db?.close())

  it('maps database errors to the consistent error shape with HTTP status codes', async () => {
    const notMember = await catchApi(E.snapshot(ws))
    expect([notMember.status, notMember.code]).toEqual([404, 'workspace_not_found'])
    const invalid = await catchApi(A.writeRecord(ws, { op: 'create', id: 'l_bad', moduleId: 'leads', data: { value: 'x' } }))
    expect([invalid.status, invalid.code]).toEqual([422, 'validation_failed'])
    expect(invalid.extra.details).toMatchObject({ name: expect.any(String), value: expect.any(String) })
  })

  it('verifies every write by reading it back', async () => {
    const created = await A.writeRecord(ws, { op: 'create', id: 'l1', moduleId: 'leads', data: { name: 'Acme', value: 10 } })
    expect(created.verified).toBe(true)
    expect(created.value).toMatchObject({ id: 'l1', version: 1, data: { name: 'Acme', value: 10 } })
    const updated = await A.writeRecord(ws, { op: 'update', id: 'l1', data: { value: 12 }, expectedVersion: 1 })
    expect(updated.value).toMatchObject({ version: 2, data: { name: 'Acme', value: 12 } })
    const deleted = await A.writeRecord(ws, { op: 'delete', id: 'l1', expectedVersion: 2 })
    expect((deleted.value as { deletedAt: string }).deletedAt).toBeTruthy()
    const purged = await A.writeRecord(ws, { op: 'purge', id: 'l1', expectedVersion: 3 })
    expect(purged.value).toMatchObject({ id: 'l1', purged: true })
    expect((await catchApi(A.getRecord(ws, 'l1'))).status).toBe(404)
  })

  it('reports a version conflict as 409 with the current version, and a batch keeps the other writes', async () => {
    await A.writeRecord(ws, { op: 'create', id: 'l2', moduleId: 'leads', data: { name: 'Beta' } })
    await A.writeRecord(ws, { op: 'update', id: 'l2', data: { name: 'Beta 2' }, expectedVersion: 1 })
    const results = await runWrites(A, ws, [
      { type: 'record', op: 'update', id: 'l2', data: { name: 'stale' }, expectedVersion: 1 },
      { type: 'record', op: 'create', id: 'l3', moduleId: 'leads', data: { name: 'Gamma' } },
      { type: 'object.upsert', kind: 'view', id: 'v_all', doc: { columns: ['name'] }, moduleId: 'leads', name: 'All' },
    ])
    expect(results[0]).toMatchObject({ ok: false, error: { status: 409, code: 'version_conflict', details: { currentVersion: 2, expectedVersion: 1 } } })
    expect(results[1]).toMatchObject({ ok: true, value: { id: 'l3', version: 1 } })
    expect(results[2]).toMatchObject({ ok: true, value: { kind: 'view', id: 'v_all', version: 1 } })
  })

  it('the request schema refuses unknown keys and malformed ids before anything runs', () => {
    expect(CrmBody.safeParse({ op: 'snapshot', workspaceId: 'ws_a' }).success).toBe(true)
    expect(CrmBody.safeParse({ op: 'snapshot', workspaceId: 'ws_a', userId: alice }).success).toBe(false)
    expect(CrmBody.safeParse({ op: 'snapshot', workspaceId: "ws'; drop table x;--" }).success).toBe(false)
    expect(CrmBody.safeParse({ op: 'record.write', workspaceId: 'ws_a', write: { op: 'create', id: 'x', moduleId: 'leads', createdBy: eve } }).success).toBe(false)
  })

  it('members, invitations and tenant isolation through the service', async () => {
    const invited = await handleCrm(A, { op: 'members.invite', workspaceId: ws, email: 'BOB@example.com', role: 'viewer' })
    expect(invited.member).toMatchObject({ userId: bob, role: 'viewer' })
    const members = (await handleCrm(B, { op: 'members.list', workspaceId: ws })).members as { email: string }[]
    expect(members.map((m) => m.email).sort()).toEqual(['alice@example.com', 'bob@example.com'])
    const viewerWrite = await catchApi(B.writeRecord(ws, { op: 'create', id: 'l_b', moduleId: 'leads', data: { name: 'x' } }))
    expect(viewerWrite.status).toBe(403)
    const unknown = await catchApi(handleCrm(A, { op: 'members.invite', workspaceId: ws, email: 'nobody@example.com', role: 'member' }))
    expect([unknown.status, unknown.code]).toEqual([404, 'user_not_found'])
    expect((await catchApi(handleCrm(E, { op: 'records.query', workspaceId: ws, moduleId: 'leads' }))).status).toBe(404)
    expect((await catchApi(handleCrm(E, { op: 'members.list', workspaceId: ws }))).status).toBe(404)
  })

  it('aggregates ignore conditions on hidden fields (no probing by count)', async () => {
    await A.upsertMember(ws, bob, 'member', null, { leads: { value: 'hidden' } })
    await A.writeRecord(ws, { op: 'create', id: 'l_secret', moduleId: 'leads', data: { name: 'S', value: 999 } })
    const all = (await B.aggregate(ws, 'leads', 'count')) as { value: number }[]
    const probe = (await B.aggregate(ws, 'leads', 'count', null, null, [{ field: 'value', op: 'equals', value: 999 }])) as { value: number }[]
    expect(probe[0].value).toBe(all[0].value)
    expect((await catchApi(B.aggregate(ws, 'leads', 'sum', 'value'))).code).toBe('field_forbidden')
  })

  it('the outbox worker delivers signed webhooks, refuses events whose actor lost access, and never targets private hosts', async () => {
    expect(isSafeWebhookUrl('https://hooks.example.com/x')).toBe(true)
    for (const bad of ['http://hooks.example.com', 'https://localhost/x', 'https://169.254.169.254/latest', 'https://10.0.0.5/x', 'https://[::1]/x', 'https://user:pw@example.com']) expect(isSafeWebhookUrl(bad)).toBe(false)

    const admin = rpcClient(db, 'service_role')
    // bob writes, then loses access before delivery: his queued events must be refused, not sent
    await A.upsertMember(ws, bob, 'member', null, {})
    await B.writeRecord(ws, { op: 'create', id: 'l_bob', moduleId: 'leads', data: { name: 'Bob lead' } })
    await A.removeMember(ws, bob)
    const sent: { url: string; headers: Record<string, string>; body: string }[] = []
    const fakeFetch = (async (url: string, init: RequestInit) => {
      sent.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) })
      return new Response('ok')
    }) as unknown as typeof fetch
    const res = await drainOutbox(admin, { worker: 'test', limit: 500, signingSecret: 'test-secret-test-secret-123', fetch: fakeFetch, webhooksFor: async () => [{ url: 'https://hooks.example.com/zedue', events: ['record.created'] }, { url: 'http://insecure.example.com' }] })
    expect(res.claimed).toBeGreaterThan(0)
    expect(res.outcomes.filter((o) => o.outcome === 'refused').length).toBeGreaterThan(0)
    expect(sent.every((s) => s.url === 'https://hooks.example.com/zedue')).toBe(true)
    expect(sent.some((s) => JSON.parse(s.body).entityId === 'l_bob')).toBe(false)
    expect(sent.length).toBeGreaterThan(0)
    expect(sent[0].headers['x-zedue-signature']).toMatch(/^sha256=[0-9a-f]{64}$/)
    // nothing is left to claim: delivered, skipped and refused events are all closed
    const again = await drainOutbox(admin, { worker: 'test2', webhooksFor: async () => [] })
    expect(again.claimed).toBe(0)
  })
})
