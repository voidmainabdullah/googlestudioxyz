import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, pgError, type Query, type TestDb } from './harness'

type J = Record<string, any>
const rpc = async (q: Query, fn: string, args: unknown[] = []): Promise<J> => {
  const rows = await q<{ r: J }>(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as r`, args)
  return rows[0].r
}
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')
const batch = (items: unknown[]) => {
  const text = JSON.stringify(items)
  return { text, sum: sha(text) }
}

describe('localStorage -> Postgres migration (0550)', () => {
  let db: TestDb
  let alice: string, eve: string
  let runId: string
  const A = () => ({ user: alice })
  const home = { id: 'ws_local_home', name: 'Home', kind: 'home', icon: 'Home', color: '#8ab4f8', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }
  const module = {
    id: 'contacts', workspaceId: 'ws_local_home', name: 'Contacts', kind: 'entity', order: 0,
    fields: [{ id: 'name', label: 'Name', type: 'shortText' }, { id: 'boss', label: 'Boss', type: 'relationship', relation: { moduleId: 'contacts' } }],
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z',
  }
  const recs = [
    { id: 'r1', workspaceId: 'ws_local_home', moduleId: 'contacts', data: { name: 'Ann', boss: 'r3' }, meta: { source: 'manual', evil: 'x' }, createdAt: '2026-01-03T00:00:00Z', updatedAt: '2026-01-03T00:00:00Z' },
    { id: 'r2', workspaceId: 'ws_local_home', moduleId: 'contacts', data: { name: 'Ben' }, createdAt: '2026-01-03T00:00:00Z', updatedAt: '2026-01-03T00:00:00Z' },
    { id: 'r_orphan', workspaceId: 'ws_local_home', moduleId: 'gone', data: { name: 'Lost' } },
  ]

  beforeAll(async () => {
    db = await createTestDb()
    alice = await db.addUser('alice@example.com')
    eve = await db.addUser('eve@example.com')
  }, 120_000)
  afterAll(async () => db?.close())

  it('refuses to migrate someone else\'s browser namespace and legacy data directly', async () => {
    const other = await pgError(db.as(A(), (q) => rpc(q, 'crm_migration_start', ['namespaced', `u:${eve}`, 'dev1', '{}'])))
    expect(other.code).toBe('ZD403')
    const legacy = await pgError(db.as(A(), (q) => rpc(q, 'crm_migration_start', ['legacy', '', 'dev1', '{}'])))
    expect(legacy.code).toBe('ZD422')
  })

  it('starts a resumable run', async () => {
    const run = await db.as(A(), (q) => rpc(q, 'crm_migration_start', ['namespaced', `u:${alice}`, 'dev1', JSON.stringify({ records: 3 })]))
    runId = run.runId
    const again = await db.as(A(), (q) => rpc(q, 'crm_migration_start', ['namespaced', `u:${alice}`, 'dev1', JSON.stringify({ records: 3 })]))
    expect(again.runId).toBe(runId)
  })

  it('rejects a batch whose checksum does not match its content', async () => {
    const b = batch([home])
    const err = await pgError(db.as(A(), (q) => rpc(q, 'crm_migration_apply_batch', [runId, 'workspace', 0, sha('something else'), b.text])))
    expect(err.message).toBe('checksum_mismatch')
  })

  it('applies batches with ids preserved, reports orphans, and is idempotent on replay', async () => {
    const w = batch([home])
    const r1 = await db.as(A(), (q) => rpc(q, 'crm_migration_apply_batch', [runId, 'workspace', 0, w.sum, w.text]))
    expect(r1.applied).toBe(1)
    const m = batch([module])
    expect((await db.as(A(), (q) => rpc(q, 'crm_migration_apply_batch', [runId, 'module', 0, m.sum, m.text]))).applied).toBe(1)
    const r = batch(recs)
    const res = await db.as(A(), (q) => rpc(q, 'crm_migration_apply_batch', [runId, 'record', 0, r.sum, r.text]))
    expect(res.applied).toBe(2)
    expect(res.orphans).toEqual([{ id: 'r_orphan', workspaceId: 'ws_local_home', moduleId: 'gone' }])
    // r1 links to r3, which has not arrived yet
    expect(JSON.stringify(res.warnings)).toContain('r3')

    const replay = await db.as(A(), (q) => rpc(q, 'crm_migration_apply_batch', [runId, 'record', 0, r.sum, r.text]))
    expect(replay.replayed).toBe(true)
    const counts = await db.q<{ n: number }>(`select count(*)::int n from public.crm_records where workspace_id = 'ws_local_home'`)
    expect(counts[0].n).toBe(2)

    const stored = await db.as(A(), (q) => rpc(q, 'crm_get_record', ['ws_local_home', 'r1']))
    expect(stored.data).toEqual({ name: 'Ann', boss: 'r3' })
    expect(stored.meta.evil).toBeUndefined()
    expect(stored.createdAt).toMatch(/^2026-01-03/)
    const ws = await db.as(A(), (q) => rpc(q, 'crm_list_workspaces'))
    expect(ws[0]).toMatchObject({ id: 'ws_local_home', isPersonal: true, role: 'owner' })
  })

  it('reusing a batch number for different data is refused', async () => {
    const other = batch([{ ...recs[1], id: 'r9' }])
    const err = await pgError(db.as(A(), (q) => rpc(q, 'crm_migration_apply_batch', [runId, 'record', 0, other.sum, other.text])))
    expect(err.message).toBe('batch_mismatch')
  })

  it('never overwrites data that is newer in the database, and flags older database rows as conflicts', async () => {
    const cur = await db.as(A(), (q) => rpc(q, 'crm_get_record', ['ws_local_home', 'r2']))
    await db.as(A(), (q) => rpc(q, 'crm_record_write', ['ws_local_home', 'update', 'r2', null, JSON.stringify({ name: 'Ben (edited online)' }), null, cur.version, null]))
    const stale = batch([{ ...recs[1], data: { name: 'Ben (old browser copy)' } }, { ...recs[0], updatedAt: '2030-01-01T00:00:00Z', data: { name: 'Ann (future)' } }, { id: 'r3', workspaceId: 'ws_local_home', moduleId: 'contacts', data: { name: 'Cat' } }])
    const res = await db.as(A(), (q) => rpc(q, 'crm_migration_apply_batch', [runId, 'record', 1, stale.sum, stale.text]))
    expect(res).toMatchObject({ applied: 1, newerInDatabase: 1 })
    expect(res.conflicts).toEqual([{ id: 'r1', workspaceId: 'ws_local_home', reason: 'record_exists_older_in_database' }])
    expect((await db.as(A(), (q) => rpc(q, 'crm_get_record', ['ws_local_home', 'r2']))).data.name).toBe('Ben (edited online)')
    expect((await db.as(A(), (q) => rpc(q, 'crm_get_record', ['ws_local_home', 'r1']))).data.name).toBe('Ann')
  })

  it('connects links across batches when the run is verified, and verifies presence', async () => {
    const fin = await db.as(A(), (q) => rpc(q, 'crm_migration_finish', [runId, 'verifying', '{}']))
    expect(fin.recordsWithDanglingLinks).toBe(0)
    const rel = await db.q(`select to_record_id from public.crm_relationships where workspace_id = 'ws_local_home' and from_record_id = 'r1'`)
    expect(rel).toEqual([{ to_record_id: 'r3' }])
    const v = await db.as(A(), (q) => rpc(q, 'crm_migration_verify', [runId, JSON.stringify([
      { kind: 'workspace', id: 'ws_local_home' }, { kind: 'module', workspaceId: 'ws_local_home', id: 'contacts' },
      { kind: 'record', workspaceId: 'ws_local_home', id: 'r1' }, { kind: 'record', workspaceId: 'ws_local_home', id: 'r_orphan' },
    ])]))
    expect(v).toMatchObject({ checked: 4, present: 3 })
    expect(v.missing).toEqual([{ kind: 'record', workspaceId: 'ws_local_home', id: 'r_orphan' }])
    const done = await db.as(A(), (q) => rpc(q, 'crm_migration_finish', [runId, 'completed_with_issues', JSON.stringify({ orphans: 1 })]))
    expect(done.status).toBe('completed_with_issues')
  })

  it('another user cannot see, resume or verify the run, and cannot migrate into the workspace', async () => {
    const list = await db.as({ user: eve }, (q) => rpc(q, 'crm_migration_runs_list'))
    expect(list).toEqual([])
    const apply = await pgError(db.as({ user: eve }, (q) => rpc(q, 'crm_migration_apply_batch', [runId, 'record', 5, sha('[]'), '[]'])))
    expect(apply.code).toBe('ZD404')
    const evRun = await db.as({ user: eve }, (q) => rpc(q, 'crm_migration_start', ['namespaced', `u:${eve}`, 'dev2', '{}']))
    const sneaky = batch([{ id: 'r_evil', workspaceId: 'ws_local_home', moduleId: 'contacts', data: { name: 'x' } }])
    const res = await db.as({ user: eve }, (q) => rpc(q, 'crm_migration_apply_batch', [evRun.runId, 'record', 0, sneaky.sum, sneaky.text]))
    expect(res.applied).toBe(0)
    expect(res.errors[0].error).toBe('forbidden')
    const wsTake = batch([{ ...home, name: 'Mine now' }])
    const taken = await db.as({ user: eve }, (q) => rpc(q, 'crm_migration_apply_batch', [evRun.runId, 'workspace', 0, wsTake.sum, wsTake.text]))
    expect(taken.conflicts[0].reason).toBe('workspace_id_taken')
  })

  it('legacy data is quarantined for the uploader only and must be claimed explicitly', async () => {
    const payload = JSON.stringify({ 'crm:records': '[]', 'crm:modules': '[]' })
    const q1 = await db.as({ user: eve }, (q) => rpc(q, 'crm_migration_quarantine', ['legacy_unnamespaced', sha(payload), payload, JSON.stringify({ keys: 2 })]))
    expect(q1.status).toBe('quarantined')
    const q2 = await db.as({ user: eve }, (q) => rpc(q, 'crm_migration_quarantine', ['legacy_unnamespaced', sha(payload), payload, '{}']))
    expect(q2.id).toBe(q1.id)
    expect(await db.as(A(), (q) => rpc(q, 'crm_migration_recovery_list'))).toEqual([])
    const peek = await pgError(db.as(A(), (q) => rpc(q, 'crm_migration_recovery_get', [q1.id])))
    expect(peek.code).toBe('ZD404')
    const claimIntoOthers = await pgError(db.as({ user: eve }, (q) => rpc(q, 'crm_migration_recovery_resolve', [q1.id, 'claimed', 'ws_local_home'])))
    expect(claimIntoOthers.code).toBe('ZD403')
    const eveHome = await db.as({ user: eve }, async (q) => (await q<{ r: string }>(`select public.crm_ensure_personal_workspace() as r`))[0].r)
    const claimed = await db.as({ user: eve }, (q) => rpc(q, 'crm_migration_recovery_resolve', [q1.id, 'claimed', eveHome]))
    expect(claimed).toMatchObject({ status: 'claimed', claimedWorkspaceId: eveHome })
    const damaged = await pgError(db.as({ user: eve }, (q) => rpc(q, 'crm_migration_quarantine', ['legacy_unnamespaced', sha('x'), 'y', '{}'])))
    expect(damaged.message).toBe('checksum_mismatch')
  })
})
