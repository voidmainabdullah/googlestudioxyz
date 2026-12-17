import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, pgError, type Query, type TestDb } from './harness'

/**
 * The CRM data layer (0450 workspaces + 0500 data + 0550 migration) on a real Postgres (PGlite). These run the actual
 * migration SQL and call the RPCs as signed-in users exactly as PostgREST would (role authenticated, auth.uid() = sub).
 */
type J = Record<string, any>
const rpc = async (q: Query, fn: string, args: unknown[] = []): Promise<J> => {
  const params = args.map((_, i) => `$${i + 1}`).join(', ')
  const rows = await q<{ r: J }>(`select public.${fn}(${params}) as r`, args)
  return rows[0].r
}
const j = (v: unknown) => JSON.stringify(v)

const DEALS = {
  id: 'deals',
  name: 'Deals',
  kind: 'transaction',
  order: 1,
  icon: 'Briefcase',
  fields: [
    { id: 'title', label: 'Title', type: 'shortText', required: true, maxLength: 80 },
    { id: 'amount', label: 'Amount', type: 'currency', min: 0 },
    { id: 'email', label: 'Email', type: 'email', unique: true },
    {
      id: 'stage', label: 'Stage', type: 'dropdown',
      options: [{ id: 'lead', label: 'Lead' }, { id: 'won', label: 'Won' }, { id: 'lost', label: 'Lost' }],
      pipeline: { trackTimeInStage: true, transitions: { lead: ['won', 'lost'], won: [], lost: ['lead'] }, requiredFields: { won: ['amount'] } },
    },
    { id: 'company', label: 'Company', type: 'relationship', relation: { moduleId: 'companies', cardinality: 'many-to-one', deletePolicy: 'restrict' } },
    { id: 'salary', label: 'Secret', type: 'number' },
  ],
}
const COMPANIES = { id: 'companies', name: 'Companies', kind: 'entity', order: 0, fields: [{ id: 'name', label: 'Name', type: 'shortText', required: true }] }

describe('CRM data layer on Postgres', () => {
  let db: TestDb
  let alice: string, bob: string, carol: string, mallory: string
  let ws: string
  const A = () => ({ user: alice })

  beforeAll(async () => {
    db = await createTestDb()
    alice = await db.addUser('alice@example.com')
    bob = await db.addUser('bob@example.com')
    carol = await db.addUser('carol@example.com')
    mallory = await db.addUser('mallory@example.com')
    ws = await db.as(A(), async (q) => (await q<{ r: string }>(`select public.crm_ensure_personal_workspace('ws_alice_home', 'Home') as r`))[0].r)
    await db.as(A(), async (q) => {
      await rpc(q, 'crm_module_upsert', [ws, j(COMPANIES), null])
      await rpc(q, 'crm_module_upsert', [ws, j(DEALS), null])
      await rpc(q, 'crm_member_upsert', [ws, bob, 'member', null, j({ deals: { salary: 'hidden', amount: 'view' } })])
      await rpc(q, 'crm_member_upsert', [ws, carol, 'viewer', null, null])
    })
  }, 120_000)
  afterAll(async () => db?.close())

  describe('workspaces', () => {
    it('creates one personal workspace per user and keeps the preferred id', async () => {
      expect(ws).toBe('ws_alice_home')
      const again = await db.as(A(), async (q) => (await q<{ r: string }>(`select public.crm_ensure_personal_workspace('other') as r`))[0].r)
      expect(again).toBe('ws_alice_home')
      const list = await db.as(A(), (q) => rpc(q, 'crm_list_workspaces'))
      expect(list.map((w: J) => w.id)).toContain('ws_alice_home')
      expect(list[0].role).toBe('owner')
    })

    it('never hands an existing workspace id to another user', async () => {
      const malloryHome = await db.as({ user: mallory }, async (q) => (await q<{ r: string }>(`select public.crm_ensure_personal_workspace('ws_alice_home') as r`))[0].r)
      expect(malloryHome).not.toBe('ws_alice_home')
      const err = await pgError(db.as({ user: mallory }, (q) => rpc(q, 'crm_workspace_create', ['ws_alice_home', 'Hijack'])))
      expect(err.code).toBe('ZD409')
    })

    it('fails closed without a signed-in user', async () => {
      const err = await pgError(db.as('anon', (q) => rpc(q, 'crm_list_workspaces')))
      // anon has no execute grant at all; an authenticated call without a sub is ZD401
      expect(err.code).toBe('42501')
      const noSub = await pgError(db.as({ user: '' }, (q) => rpc(q, 'crm_list_workspaces')))
      expect(noSub.code).toBe('ZD401')
    })

    it('keeps at least one owner and lets only owners change owners', async () => {
      const err = await pgError(db.as({ user: bob }, (q) => rpc(q, 'crm_member_upsert', [ws, bob, 'owner', null, null])))
      expect(err.code).toBe('ZD403')
      const last = await pgError(db.as(A(), (q) => rpc(q, 'crm_member_upsert', [ws, alice, 'admin', null, null])))
      expect(last.code).toBe('ZD422')
    })
  })

  describe('authorization and tenant isolation', () => {
    it('a non-member cannot read, write or even learn that a workspace exists (IDOR)', async () => {
      for (const call of [
        (q: Query) => rpc(q, 'crm_snapshot', [ws, null, 100]),
        (q: Query) => rpc(q, 'crm_get_module', [ws, 'deals']),
        (q: Query) => rpc(q, 'crm_record_write', [ws, 'create', 'r_evil', 'companies', j({ name: 'x' }), null, null, null]),
        (q: Query) => rpc(q, 'crm_records_query', [ws, 'deals', '{}']),
        (q: Query) => rpc(q, 'crm_module_upsert', [ws, j({ id: 'x', name: 'X', fields: [] }), null]),
      ]) {
        const err = await pgError(db.as({ user: mallory }, call))
        expect(err.code).toBe('ZD404')
        expect(err.message).toBe('workspace_not_found')
      }
    })

    it('direct table access is closed to signed-in users; RLS hides other tenants even from select', async () => {
      const write = await pgError(db.as({ user: mallory }, (q) => q(`insert into public.crm_records (workspace_id, id, module_id, data) values ($1, 'x', 'companies', '{}')`, [ws])))
      expect(write.code).toBe('42501')
      const read = await pgError(db.as({ user: alice }, (q) => q(`select * from public.crm_records`)))
      expect(read.code).toBe('42501')
      const feed = await db.as({ user: mallory }, (q) => q(`select * from public.crm_change_feed where workspace_id = $1`, [ws]))
      expect(feed).toHaveLength(0)
      const wsRows = await db.as({ user: mallory }, (q) => q(`select * from public.workspaces where id = $1`, [ws]))
      expect(wsRows).toHaveLength(0)
    })

    it('roles limit what members can do', async () => {
      const viewerWrite = await pgError(db.as({ user: carol }, (q) => rpc(q, 'crm_record_write', [ws, 'create', 'c_viewer', 'companies', j({ name: 'Nope' }), null, null, null])))
      expect(viewerWrite.code).toBe('ZD403')
      const memberSchema = await pgError(db.as({ user: bob }, (q) => rpc(q, 'crm_module_upsert', [ws, j({ id: 'm2', name: 'M2', fields: [] }), null])))
      expect(memberSchema.code).toBe('ZD403')
      const memberPurge = await pgError(db.as({ user: bob }, (q) => rpc(q, 'crm_record_write', [ws, 'purge', 'whatever', null, null, null, 1, null])))
      expect(memberPurge.code).toBe('ZD403')
      const created = await db.as({ user: bob }, (q) => rpc(q, 'crm_record_write', [ws, 'create', 'c_bob', 'companies', j({ name: 'Bob Inc' }), null, null, null]))
      expect(created.createdBy).toBe(bob)
    })

    it('explicit per-member grants and denies override the role', async () => {
      await db.as(A(), (q) => rpc(q, 'crm_member_upsert', [ws, carol, 'viewer', j({ grant: ['records.create'], deny: ['records.read'] }), null]))
      const perms = await db.as({ user: carol }, async (q) => (await q<{ r: string[] }>(`select public.crm_my_permissions($1) as r`, [ws]))[0].r)
      expect(perms).toContain('records.create')
      expect(perms).not.toContain('records.read')
      await db.as(A(), (q) => rpc(q, 'crm_member_upsert', [ws, carol, 'viewer', j({}), null]))
    })

    it('field-level access: hidden fields are masked on read and view-only fields cannot be written', async () => {
      await db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'c_acme', 'companies', j({ name: 'Acme' }), null, null, null]))
      await db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'd_secret', 'deals', j({ title: 'Big', amount: 10, salary: 99, company: 'c_acme' }), null, null, null]))
      const seen = await db.as({ user: bob }, (q) => rpc(q, 'crm_get_record', [ws, 'd_secret']))
      expect(seen.data.salary).toBeUndefined()
      expect(seen.data.title).toBe('Big')
      const err = await pgError(db.as({ user: bob }, (q) => rpc(q, 'crm_record_write', [ws, 'update', 'd_secret', null, j({ amount: 5 }), null, seen.version, null])))
      expect(err.code).toBe('ZD403')
      expect(err.message).toBe('field_forbidden')
      // filtering on a hidden field must not leak it either
      const filtered = await db.as({ user: bob }, (q) => rpc(q, 'crm_records_query', [ws, 'deals', j({ where: [{ field: 'salary', op: 'equals', value: 99 }] })]))
      expect(filtered.records.every((r: J) => r.data.salary === undefined)).toBe(true)
      // a member can still edit a field they have full access to
      const ok = await db.as({ user: bob }, (q) => rpc(q, 'crm_record_write', [ws, 'update', 'd_secret', null, j({ title: 'Bigger' }), null, seen.version, null]))
      expect(ok.version).toBe(seen.version + 1)
    })
  })

  describe('records: validation, versions, history', () => {
    it('validates dynamic fields against the module schema', async () => {
      const bad = await pgError(db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'd_bad', 'deals', j({ amount: 'lots', email: 'nope', stage: 'zzz', hacker: 1 }), null, null, null])))
      expect(bad.code).toBe('ZD422')
      const detail = JSON.parse(bad.detail ?? '{}')
      expect(Object.keys(detail).sort()).toEqual(['amount', 'email', 'hacker', 'stage', 'title'])
      const negative = await pgError(db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'd_neg', 'deals', j({ title: 'x', amount: -1 }), null, null, null])))
      expect(JSON.parse(negative.detail ?? '{}').amount).toMatch(/at least 0/)
      const long = await pgError(db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'd_long', 'deals', j({ title: 'x'.repeat(81) }), null, null, null])))
      expect(long.code).toBe('ZD422')
    })

    it('enforces unique fields (case-insensitive) and keeps ids stable', async () => {
      await db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'd_u1', 'deals', j({ title: 'One', email: 'a@b.co' }), null, null, null]))
      const dup = await pgError(db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'd_u2', 'deals', j({ title: 'Two', email: 'A@B.CO' }), null, null, null])))
      expect(JSON.parse(dup.detail ?? '{}').email).toMatch(/unique/)
      const taken = await pgError(db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'd_u1', 'deals', j({ title: 'Again' }), null, null, null])))
      expect(taken.message).toBe('id_taken')
    })

    it('a retried create with the same mutation id is idempotent', async () => {
      const first = await db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'd_idem', 'deals', j({ title: 'Once' }), null, null, 'mut_1']))
      const second = await db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'd_idem', 'deals', j({ title: 'Once' }), null, null, 'mut_1']))
      expect(second.version).toBe(first.version)
      const events = await db.q(`select count(*)::int n from public.genius_domain_events where record_id = 'd_idem' and type = 'record.created'`)
      expect(events[0].n).toBe(1)
    })

    it('optimistic concurrency: a stale version is rejected with the current version', async () => {
      const r = await db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'd_occ', 'deals', j({ title: 'v1' }), null, null, null]))
      expect(r.version).toBe(1)
      const v2 = await db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'update', 'd_occ', null, j({ title: 'v2' }), null, 1, null]))
      expect(v2.version).toBe(2)
      const stale = await pgError(db.as({ user: bob }, (q) => rpc(q, 'crm_record_write', [ws, 'update', 'd_occ', null, j({ title: 'bob' }), null, 1, null])))
      expect(stale.code).toBe('ZD409')
      expect(stale.message).toBe('version_conflict')
      expect(JSON.parse(stale.detail ?? '{}')).toMatchObject({ currentVersion: 2, expectedVersion: 1 })
      const missing = await pgError(db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'update', 'd_occ', null, j({ title: 'x' }), null, null, null])))
      expect(missing.code).toBe('ZD422')
      const after = await db.as(A(), (q) => rpc(q, 'crm_get_record', [ws, 'd_occ']))
      expect(after.data.title).toBe('v2')
    })

    it('pipelines: allowed transitions, required fields per stage, time-in-stage stamps', async () => {
      const r = await db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'd_pipe', 'deals', j({ title: 'P', stage: 'lead' }), null, null, null]))
      expect(r.meta.stageEnteredAt.stage).toBeTruthy()
      const needsAmount = await pgError(db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'update', 'd_pipe', null, j({ stage: 'won' }), null, 1, null])))
      expect(JSON.parse(needsAmount.detail ?? '{}').stage).toMatch(/fill in Amount/)
      const won = await db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'update', 'd_pipe', null, j({ stage: 'won', amount: 5 }), null, 1, null]))
      const back = await pgError(db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'update', 'd_pipe', null, j({ stage: 'lead' }), null, won.version, null])))
      expect(JSON.parse(back.detail ?? '{}').stage).toMatch(/cannot move/)
    })

    it('relationships must point at live records in the same workspace, and restrict blocks deletes', async () => {
      const otherWs = await db.as({ user: mallory }, async (q) => (await q<{ r: string }>(`select public.crm_ensure_personal_workspace() as r`))[0].r)
      await db.as({ user: mallory }, (q) => rpc(q, 'crm_module_upsert', [otherWs, j(COMPANIES), null]))
      await db.as({ user: mallory }, (q) => rpc(q, 'crm_record_write', [otherWs, 'create', 'c_foreign', 'companies', j({ name: 'Foreign' }), null, null, null]))
      const cross = await pgError(db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'd_cross', 'deals', j({ title: 'x', company: 'c_foreign' }), null, null, null])))
      expect(cross.code).toBe('ZD422')
      const related = await db.as(A(), (q) => rpc(q, 'crm_related_records', [ws, 'c_acme']))
      expect(JSON.stringify(related)).toContain('d_secret')
      const acme = await db.as(A(), (q) => rpc(q, 'crm_get_record', [ws, 'c_acme']))
      const blocked = await pgError(db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'delete', 'c_acme', null, null, null, acme.version, null])))
      expect(blocked.message).toBe('restricted')
    })

    it('soft delete, restore and purge, with an append-only history', async () => {
      const c = await db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'c_tmp', 'companies', j({ name: 'Tmp' }), null, null, null]))
      const del = await db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'delete', 'c_tmp', null, null, null, c.version, null]))
      expect(del.deletedAt).toBeTruthy()
      const hidden = await db.as(A(), (q) => rpc(q, 'crm_records_query', [ws, 'companies', '{}']))
      expect(hidden.records.map((r: J) => r.id)).not.toContain('c_tmp')
      const res = await db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'restore', 'c_tmp', null, null, null, del.version, null]))
      expect(res.deletedAt).toBeNull()
      await db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'purge', 'c_tmp', null, null, null, res.version, null]))
      const hist = await db.as(A(), (q) => rpc(q, 'crm_record_history', [ws, 'c_tmp', 10]))
      expect(hist.map((h: J) => h.op)).toEqual(expect.arrayContaining(['create', 'delete', 'restore', 'purge']))
      const rewrite = await pgError(db.q(`update public.crm_record_versions set data = '{}' where record_id = 'c_tmp'`))
      expect(rewrite.message).toMatch(/append-only/)
    })

    it('query and aggregate', async () => {
      const q1 = await db.as(A(), (q) => rpc(q, 'crm_records_query', [ws, 'deals', j({ search: 'Bigger' })]))
      expect(q1.records.map((r: J) => r.id)).toContain('d_secret')
      const sum = await db.as(A(), (q) => rpc(q, 'crm_records_aggregate', [ws, 'deals', 'sum', 'amount', null, '[]']))
      expect(JSON.stringify(sum)).toMatch(/15/)
    })
  })

  describe('events, outbox, change feed', () => {
    it('emits domain events, outbox rows, a change-feed row and an audit row in the same transaction as the write', async () => {
      await db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'd_evt', 'deals', j({ title: 'E', stage: 'lead' }), null, null, null]))
      await db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'update', 'd_evt', null, j({ stage: 'lost' }), null, 1, null]))
      const events = await db.q<{ type: string; record_version: number; workspace_id: string }>(`select type, record_version, workspace_id from public.genius_domain_events where record_id = 'd_evt' order by occurred_at, type`)
      expect(events.map((e) => e.type).sort()).toEqual(['field.changed', 'record.created', 'record.updated', 'stage.transitioned'])
      expect(events.every((e) => e.workspace_id === ws)).toBe(true)
      const outbox = await db.q(`select o.status from public.genius_outbox o join public.genius_domain_events e on e.event_id = o.event_id where e.record_id = 'd_evt'`)
      expect(outbox).toHaveLength(4)
      const feed = await db.q(`select op, version from public.crm_change_feed where entity_id = 'd_evt' order by id`)
      expect(feed).toEqual([{ op: 'create', version: 1 }, { op: 'update', version: 2 }])
      const audit = await db.q(`select action from public.crm_audit_events where entity_id = 'd_evt' order by id`)
      expect(audit.map((a) => a.action)).toEqual(['record.created', 'record.updated'])
    })

    it('a failed write leaves no event, outbox, feed or history behind', async () => {
      const before = await db.q<{ n: number }>(`select (select count(*) from public.genius_outbox)::int + (select count(*) from public.crm_change_feed)::int + (select count(*) from public.crm_record_versions)::int as n`)
      await pgError(db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'update', 'd_evt', null, j({ title: 'stale' }), null, 1, null])))
      await pgError(db.as(A(), (q) => rpc(q, 'crm_record_write', [ws, 'create', 'd_invalid', 'deals', j({ amount: 'x' }), null, null, null])))
      const after = await db.q<{ n: number }>(`select (select count(*) from public.genius_outbox)::int + (select count(*) from public.crm_change_feed)::int + (select count(*) from public.crm_record_versions)::int as n`)
      expect(after[0].n).toBe(before[0].n)
    })

    it('workers claim with a lease, re-verify actor permission and version, and retry with backoff', async () => {
      const userClaim = await pgError(db.as(A(), (q) => rpc(q, 'crm_outbox_claim', ['w', 10, 60])))
      expect(userClaim.code).toBe('42501')
      const claimed = await db.as('service_role', (q) => rpc(q, 'crm_outbox_claim', ['worker-1', 500, 60]))
      expect(claimed.length).toBeGreaterThan(0)
      const again = await db.as('service_role', (q) => rpc(q, 'crm_outbox_claim', ['worker-2', 500, 60]))
      expect(again).toHaveLength(0)
      const evt = claimed.find((e: J) => e.entityId === 'd_evt' && e.type === 'record.created')
      const verify = await db.as('service_role', (q) => rpc(q, 'crm_outbox_verify', [evt.eventId]))
      expect(verify).toMatchObject({ ok: true, stale: true, currentVersion: 2 })
      // a removed member's queued events are no longer allowed to run
      const bobEvt = claimed.find((e: J) => e.actorId === bob)
      await db.as(A(), (q) => rpc(q, 'crm_member_remove', [ws, bob]))
      const bobVerify = await db.as('service_role', (q) => rpc(q, 'crm_outbox_verify', [bobEvt.eventId]))
      expect(bobVerify).toMatchObject({ ok: false, reason: 'actor_not_permitted' })
      await db.as(A(), (q) => rpc(q, 'crm_member_upsert', [ws, bob, 'member', null, j({ deals: { salary: 'hidden', amount: 'view' } })]))
      await db.as('service_role', (q) => q(`select public.crm_outbox_complete($1, false, 'boom', 60, 8)`, [evt.eventId]))
      const row = await db.q<{ status: string; last_error: string; delay: number }>(`select status, last_error, extract(epoch from next_attempt_at - now())::int as delay from public.genius_outbox where event_id = $1`, [evt.eventId])
      expect(row[0]).toMatchObject({ status: 'pending', last_error: 'boom' })
      expect(row[0].delay).toBeGreaterThanOrEqual(100)
    })

    it('a member can catch up from the change feed; a stranger cannot', async () => {
      const changes = await db.as({ user: bob }, (q) => rpc(q, 'crm_changes_since', [ws, 0, 1000]))
      expect(changes.length).toBeGreaterThan(5)
      const err = await pgError(db.as({ user: mallory }, (q) => rpc(q, 'crm_changes_since', [ws, 0, 10])))
      expect(err.code).toBe('ZD404')
    })
  })

  describe('schema writes', () => {
    it('module upserts are versioned; counters-only saves never conflict', async () => {
      const m = await db.as(A(), (q) => rpc(q, 'crm_get_module', [ws, 'deals']))
      expect(m.fields.map((f: J) => f.id)).toEqual(DEALS.fields.map((f) => f.id))
      const counters = await db.as(A(), (q) => rpc(q, 'crm_module_upsert', [ws, j({ ...m, counters: { autoId: 7 } }), null]))
      expect(counters.version).toBe(m.version)
      expect(counters.counters.autoId).toBe(7)
      const renamed = await db.as(A(), (q) => rpc(q, 'crm_module_upsert', [ws, j({ ...m, name: 'Opportunities' }), m.version]))
      expect(renamed.version).toBe(m.version + 1)
      const stale = await pgError(db.as(A(), (q) => rpc(q, 'crm_module_upsert', [ws, j({ ...m, name: 'Old' }), m.version])))
      expect(stale.message).toBe('version_conflict')
    })

    it('objects (views, dashboards, widgets) are versioned and permissioned', async () => {
      const v = await db.as(A(), (q) => rpc(q, 'crm_object_upsert', [ws, 'view', 'v1', j({ filters: [] }), null, 'deals', null, 'All deals', 0]))
      expect(v.version).toBe(1)
      const stale = await pgError(db.as(A(), (q) => rpc(q, 'crm_object_upsert', [ws, 'view', 'v1', j({ filters: [1] }), 7, 'deals', null, 'All deals', 0])))
      expect(stale.message).toBe('version_conflict')
      const viewer = await pgError(db.as({ user: carol }, (q) => rpc(q, 'crm_object_upsert', [ws, 'dashboard', 'd1', '{}', null, null, null, 'Dash', 0])))
      expect(viewer.code).toBe('ZD403')
    })

    it('snapshot returns everything a member may see', async () => {
      const snap = await db.as({ user: bob }, (q) => rpc(q, 'crm_snapshot', [ws, null, 1000]))
      expect(snap.workspace.role).toBe('member')
      expect(snap.modules.map((m: J) => m.id)).toEqual(['companies', 'deals'])
      expect(snap.records.find((r: J) => r.id === 'd_secret').data.salary).toBeUndefined()
      expect(snap.objects.map((o: J) => o.id)).toContain('v1')
    })
  })
})
