import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PostgresLedger } from '#/server/genius/ledger'
import { pgError, createTestDb, rpcClient, type TestDb } from './harness'
import { ledgerContract } from '../memstrata-contract'

let db: TestDb
// the harness sends a bare string to a jsonb parameter as text; supabase-js sends it as a JSON string. Encode it the same way here.
const admin = () => {
  const c = rpcClient(db, 'service_role')
  return { rpc: (fn: string, a: Record<string, unknown> = {}) => c.rpc(fn, typeof a.p_value === 'string' ? { ...a, p_value: JSON.stringify(a.p_value) } : a) }
}
/** a stand-in for the signed-in user's repository: they are a member of exactly these workspaces */
const memberOf = (ids: string[]) => ({ listWorkspaces: async () => ids.map((id) => ({ id })) }) as never
const wsId = () => `ws_${Math.random().toString(36).slice(2, 8)}`

beforeAll(async () => { db = await createTestDb() }, 120_000)
afterAll(() => db?.close())

ledgerContract('Postgres (migration 0850)', async () => {
  const ws = wsId(), other = wsId()
  return { ledger: new PostgresLedger(admin(), memberOf([ws, other])), ws, other }
})

describe('MemStrata on Postgres: access and integrity', () => {
  it('is append-only: a stored fact cannot be edited or deleted, even by the database owner', async () => {
    const ws = wsId()
    const f = await new PostgresLedger(admin(), memberOf([ws])).assert(ws, { subject: 'workspace', predicate: 'append_only', value: 'a' })
    expect((await pgError(db.q(`update memstrata_facts set value = '"b"' where id = $1`, [f.id]))).message).toMatch(/append-only/)
    expect((await pgError(db.q(`delete from memstrata_facts where id = $1`, [f.id]))).message).toMatch(/append-only/)
  })
  it('signed-in users and anon cannot touch the ledger directly', async () => {
    const u = await db.addUser('x@example.com')
    for (const who of [{ user: u }, 'anon'] as const) {
      const r = await rpcClient(db, who).rpc('memstrata_query', { p_workspace: 'ws_x' })
      expect(r.error).toBeTruthy()
      expect((await pgError(db.as(who, (q) => q(`select * from memstrata_facts`)))).message).toMatch(/permission denied/)
    }
  })
  it('refuses a workspace the user is not a member of', async () => {
    const l = new PostgresLedger(admin(), memberOf([]))
    await expect(l.query('ws_x')).rejects.toMatchObject({ status: 404 })
    await expect(l.assert('ws_x', { subject: 's', predicate: 'p', value: 1 })).rejects.toMatchObject({ status: 404 })
  })
})
