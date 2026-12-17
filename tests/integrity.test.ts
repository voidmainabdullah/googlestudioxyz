import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { useRunStore, useWorkflowStore } from '#/stores/collections'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { getStorageNamespace, setStorageNamespace, storageKey } from '#/services/storage/storageService'
import { storeId } from '#/genius/compiler/ids'
import { revisionOf } from '#/genius/config/model'
import { readConfig } from '#/genius/config/storePort'
import {commitConfig, submitProposal, undoVersion} from '#/genius/service/builder'
import { applyProposal, activateWorkflow, historyOf, reviewWorkflow, rollback} from '#/genius/service/actions'
import { acceptProposal } from '#/genius/service/builder'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { verifyChanges } from '#/genius/service/verify'
import { computePlanHash } from '#/genius/service/planHash'
import { fingerprints } from '#/genius/state/fingerprint'
import { useGeniusStore } from '#/genius/state/geniusStore'
import { getTenantId, setTenantId } from '#/genius/tenant'
import { onRecordEvent } from '#/utils/events'
import { handleRecordEvent } from '#/services/workflowEngine'
import type { Workflow } from '#/types'
import { buildSchoolWorld, resetWorld, WS, acceptApproved, applyApproved } from './helpers'

const cfg = () => readConfig(WS)
const moduleByName = (name: string) => cfg().modules.find((m) => m.name === name)!
const addField = (moduleName: string, id: string, label: string, rev = revisionOf(cfg())) => ({
  schemaVersion: 1,
  expected_revision: rev,
  summary: `Add ${label} to ${moduleName}`,
  ops: [{ op: 'add_field', moduleId: moduleByName(moduleName).id, field: { id, label, type: 'shortText' } }],
})
const propose = (raw: unknown, baseFingerprints = fingerprints(cfg())) => submitProposal(WS, { kind: 'patch', raw, request: 'change', intent: 'modify', baseFingerprints }).proposal
const fieldLabels = (moduleName: string) => moduleByName(moduleName).fields.map((f) => f.label)

describe('versions, stale revisions and failed writes (real stores)', () => {
  beforeEach(async () => {
    await buildSchoolWorld()
  })

  it('stale revision: a change to something nobody touched since is rebased; a change to something that moved is refused, and nothing is overwritten', () => {
    const designedAt = revisionOf(cfg())
    const baseFp = fingerprints(cfg())
    const a = propose(addField('Guardians', 'consent', 'Consent', designedAt), baseFp)
    expect(a.state).toBe('validated')
    expect(acceptApproved(a.id).ok).toBe(true)
    expect(revisionOf(cfg())).not.toBe(designedAt)

    // designed against the OLD revision, but Classes has not changed since: safe to apply
    const unrelated = propose(addField('Classes', 'room', 'Room', designedAt), baseFp)
    expect(unrelated.state).toBe('validated')
    expect(acceptApproved(unrelated.id).ok).toBe(true)
    expect(fieldLabels('Classes')).toContain('Room')

    // designed against the OLD revision and touching Guardians, which has since changed: refused
    const conflicting = propose(addField('Guardians', 'notes2', 'More notes', designedAt), baseFp)
    expect(conflicting.state).toBe('draft')
    expect(conflicting.issues.some((i) => i.code === 'STALE_CONFLICT')).toBe(true)
    const before = revisionOf(cfg())
    expect(acceptApproved(conflicting.id).ok).toBe(false)
    expect(revisionOf(cfg())).toBe(before)
    expect(fieldLabels('Guardians')).toContain('Consent')
    expect(fieldLabels('Guardians')).not.toContain('More notes')
  })

  it('a proposal that no longer validates leaves the CRM byte-for-byte intact', () => {
    const before = JSON.stringify(cfg())
    const bad = propose({ schemaVersion: 1, expected_revision: revisionOf(cfg()), summary: 'bad', ops: [{ op: 'add_field', moduleId: 'mod_does_not_exist', field: { id: 'x', label: 'X', type: 'shortText' } }] })
    expect(bad.state).toBe('draft')
    expect(acceptApproved(bad.id).ok).toBe(false)
    expect(JSON.stringify(cfg())).toBe(before)
    expect(useGeniusStore.getState().versions).toHaveLength(1)
  })

  it('a write that fails half way is rolled back completely (no half-built CRM, no version, no nav change)', () => {
    const live = cfg()
    const before = JSON.stringify(live)
    const next = structuredClone(live)
    next.modules = next.modules.map((m) => (m.name === 'Classes' ? { ...m, name: 'Renamed' } : m))
    const versions = useGeniusStore.getState().versions.length
    const res = commitConfig(next, {
      workspaceId: WS, kind: 'patch', summary: 'will fail', jobKey: 'job_fail', changes: [], warnings: [], navAdds: [], navRemoves: [],
      navFix: () => {
        throw new Error('disk full')
      },
    })
    expect(res.ok).toBe(false)
    expect(JSON.stringify(cfg())).toBe(before)
    expect(useGeniusStore.getState().versions).toHaveLength(versions)
    // and the same job can be retried afterwards because nothing was recorded
    expect(commitConfig(next, { workspaceId: WS, kind: 'patch', summary: 'retry', jobKey: 'job_fail', changes: [], warnings: [], navAdds: [], navRemoves: [] }).ok).toBe(true)
    expect(moduleByName('Renamed')).toBeTruthy()
  })

  it('retrying an accepted change (double click, network retry) creates nothing twice', () => {
    const p = propose(addField('Classes', 'room', 'Room'))
    const first = acceptApproved(p.id)
    const second = acceptApproved(p.id)
    expect(first.ok && !first.duplicate).toBe(true)
    expect(second.ok && second.duplicate).toBe(true)
    expect(moduleByName('Classes').fields.filter((f) => f.label === 'Room')).toHaveLength(1)
    expect(historyOf(WS)).toHaveLength(2)
    // the same ops submitted again as a NEW proposal are rejected by the validator rather than duplicating the field
    const again = propose(addField('Classes', 'room', 'Room'))
    expect(again.state).toBe('draft')
  })

  it('undo does not overwrite a manual edit made after the change', () => {
    const p = propose(addField('Guardians', 'consent', 'Consent'))
    const res = acceptApproved(p.id)
    if (!res.ok) throw new Error('setup')
    // a person renames the new field by hand
    const guardians = moduleByName('Guardians')
    useModuleStore.getState().update(guardians.id, { fields: guardians.fields.map((f) => (f.label === 'Consent' ? { ...f, label: 'Photo consent' } : f)) })
    const undo = undoVersion(res.version.id)
    expect(undo.ok).toBe(false)
    expect(undo.ok === false && 'conflicts' in undo && undo.conflicts.join(' ')).toMatch(/edited after this change/)
    expect(fieldLabels('Guardians')).toContain('Photo consent')
    expect(historyOf(WS).find((v) => v.id === res.version.id)?.undone).toBeUndefined()
  })

  it('undo of an older change keeps later edits to OTHER components', () => {
    const a = acceptApproved(propose(addField('Guardians', 'consent', 'Consent')).id)
    const b = acceptApproved(propose(addField('Classes', 'room', 'Room')).id)
    if (!a.ok || !b.ok) throw new Error('setup')
    const r = rollback(a.version.id)
    expect(r.ok).toBe(true)
    expect(fieldLabels('Guardians')).not.toContain('Consent')
    expect(fieldLabels('Classes')).toContain('Room')
    expect(rollback(a.version.id).ok).toBe(false) // already undone
  })

  it('applying a destructive proposal needs an explicit confirmation', () => {
    const p = propose({ schemaVersion: 1, expected_revision: revisionOf(cfg()), summary: 'Remove the academic year', ops: [{ op: 'remove_field', moduleId: moduleByName('Classes').id, id: 'academic_year' }] })
    expect(p.state).toBe('validated')
    expect(p.changes.some((c) => c.destructive)).toBe(true)
    const r = applyApproved(p.id)
    expect(r.ok).toBe(false)
    expect(fieldLabels('Classes')).toContain('Academic year')
    expect(applyApproved(p.id, { confirmDestructive: true }).ok).toBe(true)
    expect(fieldLabels('Classes')).not.toContain('Academic year')
  })
})

describe('Review & Apply is bound to the reviewed plan hash (real stores)', () => {
  it('refuses a stale or wrong hash, changes nothing, then applies the exact reviewed plan', () => {
    const p = propose(addField('Classes', 'wing', 'Wing'))
    expect(p.state).toBe('validated')
    const reviewed = computePlanHash(useGeniusStore.getState().proposals.find((x) => x.id === p.id)!)
    const bad = applyProposal(p.id, { approvedPlanHash: 'f'.repeat(64) })
    expect(bad.ok).toBe(false)
    expect(fieldLabels('Classes')).not.toContain('Wing')
    // the plan is edited after review: the old approval is void
    useGeniusStore.getState().patchProposal(p.id, { summary: p.summary, baseRevision: 'rev_other' })
    expect(applyProposal(p.id, { approvedPlanHash: reviewed }).ok).toBe(false)
    expect(fieldLabels('Classes')).not.toContain('Wing')
    useGeniusStore.getState().patchProposal(p.id, { baseRevision: p.baseRevision })
    expect(applyProposal(p.id, { approvedPlanHash: reviewed }).ok).toBe(true)
    expect(fieldLabels('Classes')).toContain('Wing')
  })
})

describe('no mutation path runs without the approved plan hash (negative tests)', () => {
  const cast = (v: unknown) => v as never
  it('applyProposal and acceptProposal refuse a missing, empty, malformed or non-string hash and change nothing', () => {
    const p = propose(addField('Classes', 'dorm', 'Dorm'))
    expect(p.state).toBe('validated')
    for (const bad of [undefined, null, '', 'abc', 123, 'g'.repeat(64), 'F'.repeat(64), {}]) {
      expect(applyProposal(p.id, cast({ approvedPlanHash: bad })).ok).toBe(false)
      expect(applyProposal(p.id, cast({})).ok).toBe(false)
      expect(acceptProposal(p.id, cast(bad)).ok).toBe(false)
    }
    expect(fieldLabels('Classes')).not.toContain('Dorm')
    expect(useGeniusStore.getState().proposals.find((x) => x.id === p.id)!.state).toBe('validated')
  })
  it('a hash reviewed for one proposal cannot approve another', () => {
    const a = propose(addField('Classes', 'a1', 'Alpha'))
    const b = propose(addField('Classes', 'b1', 'Beta'))
    const hashA = computePlanHash(useGeniusStore.getState().proposals.find((x) => x.id === a.id)!)
    expect(acceptProposal(b.id, hashA).ok).toBe(false)
    expect(fieldLabels('Classes')).not.toContain('Beta')
  })
  it('only the apply and builder services commit a proposal: no other source file calls acceptProposal', () => {
    const files: string[] = []
    const walk = (d: string) => { for (const n of readdirSync(d)) { const f = join(d, n); statSync(f).isDirectory() ? walk(f) : /\.(ts|tsx)$/.test(f) && files.push(f) } }
    walk(join(process.cwd(), 'src'))
    const callers = files.filter((f) => /\bacceptProposal\(/.test(readFileSync(f, 'utf8'))).map((f) => f.replace(process.cwd() + '/', ''))
    expect(callers.sort()).toEqual(['src/genius/service/actions.ts', 'src/genius/service/builder.ts'])
  })
})

describe('workflow activation is an explicit, reviewed action', () => {
  beforeEach(async () => {
    await buildSchoolWorld()
  })
  const reminder = () => useWorkflowStore.getState().items.find((w) => w.id.endsWith('fee_reminder'))!

  it('refuses without the approval flag, then without a reviewed dry run, then succeeds', () => {
    expect(activateWorkflow(reminder().id, { approved: false })).toMatchObject({ ok: false, code: 'APPROVAL_REQUIRED' })
    expect(activateWorkflow(reminder().id, { approved: true })).toMatchObject({ ok: false, code: 'DRY_RUN_REQUIRED' })
    expect(reminder().enabled).toBe(false)
    expect(reviewWorkflow(reminder().id)).toBeTruthy()
    expect(activateWorkflow(reminder().id, { approved: true, note: 'looked at the dry run' })).toEqual({ ok: true })
    expect(reminder().enabled).toBe(true)
  })

  it('a dry run made BEFORE the workflow was edited does not count', async () => {
    reviewWorkflow(reminder().id)
    await new Promise((r) => setTimeout(r, 5))
    useWorkflowStore.getState().update(reminder().id, { actions: [{ id: 'a1', type: 'notify', message: 'changed' }] })
    expect(activateWorkflow(reminder().id, { approved: true })).toMatchObject({ ok: false, code: 'DRY_RUN_REQUIRED' })
  })
})

describe('workflow loops (live event bus)', () => {
  let off = () => {}
  beforeAll(async () => {
    await buildSchoolWorld()
  })
  beforeEach(() => {
    off = onRecordEvent(handleRecordEvent)
  })
  afterEach(() => off())

  it('two workflows that undo each other stop after one lap, with a recorded reason, and the data settles', () => {
    const students = storeId('module', WS, 'students')
    const mk = (id: string, trigger: string, setField: string, value: unknown): Workflow => ({
      id, workspaceId: WS, moduleId: students, name: id, enabled: true, origin: 'manual',
      trigger: { type: 'field_changed', fieldId: trigger }, conditions: [], actions: [{ id: 'a1', type: 'update_record', fieldId: setField, value }],
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    })
    // A: when first_name changes -> set last_name 'Alpha'.  B: when last_name changes -> set first_name 'Beta'.  Together an endless ping-pong.
    useWorkflowStore.getState().add(mk('loop_a', 'first_name', 'last_name', 'Alpha'))
    useWorkflowStore.getState().add(mk('loop_b', 'last_name', 'first_name', 'Beta'))
    const created = useRecordStore.getState().create(storeId('module', WS, 'students'), { first_name: 'Zed', last_name: 'Zee', admission_no: 'LOOP-1' })
    const id = created.record!.id
    const runsBefore = useRunStore.getState().runs.length
    useRecordStore.getState().update(id, { first_name: 'Changed' })
    const runs = useRunStore.getState().runs.slice(0, useRunStore.getState().runs.length - runsBefore + 0)
    expect(runs.length).toBeLessThan(20)
    expect(useRunStore.getState().runs.some((r) => /loop (prevention|protection)/.test(r.message))).toBe(true)
    const final = useRecordStore.getState().records.find((r) => r.id === id)!
    expect(['Alpha', 'Zee']).toContain(final.data.last_name)
    expect(['Beta', 'Changed']).toContain(final.data.first_name)
  })
})

describe('tenant isolation of what is remembered', () => {
  const was = { ns: getStorageNamespace(), tenant: getTenantId() }
  afterEach(() => {
    setStorageNamespace(was.ns)
    setTenantId(was.tenant)
  })
  it('storage keys are namespaced per user id and cannot be escaped', () => {
    setStorageNamespace('user_a')
    const a = storageKey('crm:genius')
    setStorageNamespace('user_b')
    const b = storageKey('crm:genius')
    expect(a).not.toBe(b)
    expect(a).toContain('user_a')
    expect(b).toContain('user_b')
    expect(() => setStorageNamespace('../other')).toThrow()
    expect(() => setStorageNamespace('a:b')).toThrow()
  })
  it('an unsafe tenant id falls back to a harmless local tenant instead of being used in cache keys', () => {
    setTenantId('user_a')
    expect(getTenantId()).toBe('user_a')
    setTenantId('a|b')
    expect(getTenantId()).toBe('local')
    setTenantId(null)
    expect(getTenantId()).toBe('local')
  })
  it('the project id embeds the tenant, so the same workspace id under two tenants never collides', async () => {
    const { projectIdFor } = await import('#/genius/compiler/ids')
    expect(projectIdFor('user_a', 'ws_1')).not.toBe(projectIdFor('user_b', 'ws_1'))
  })
})

void resetWorld

describe('independent post-apply verification (real stores)', () => {
  beforeEach(async () => {
    await buildSchoolWorld()
  })

  it('reads the saved configuration back and reports SUCCESS with evidence, and stores it on the proposal', () => {
    const p = propose(addField('Classes', 'verify_me', 'Verify me'))
    const r = acceptApproved(p.id)
    expect(r.ok).toBe(true)
    const v = useGeniusStore.getState().proposals.find((x) => x.id === p.id)!.verification!
    expect(v.status).toBe('SUCCESS')
    expect(v.verified).toBe(v.checked)
    expect(v.results.some((x) => x.change.kind === 'field' && /is saved/.test(x.evidence))).toBe(true)
    expect(useGeniusStore.getState().audit.some((a) => a.action === 'proposal_verified' && a.target === p.id)).toBe(true)
  })
  it('detects a promised change that is not in the saved state (partial and total failure), never trusting the handler', () => {
    const live = readConfig(WS)
    const cls = live.modules.find((m) => m.name === 'Classes')!
    const have = { kind: 'field' as const, op: 'add' as const, id: cls.fields[0].id, moduleId: cls.id, label: 'exists' }
    const ghost = { kind: 'field' as const, op: 'add' as const, id: 'ghost_field', moduleId: cls.id, label: 'ghost' }
    const partial = verifyChanges([have, ghost], live)
    expect(partial.status).toBe('PARTIAL_SUCCESS')
    expect(partial.failed.map((f) => f.change.id)).toEqual(['ghost_field'])
    expect(verifyChanges([ghost], live).status).toBe('FAILURE')
    expect(verifyChanges([{ ...have, op: 'remove' }], live).failed[0].status).toBe('unexpected')
    // a data flow is stored by the Data Flow adapter, so it has no read-back in the configuration; a pipeline that is not saved is now reported missing
    expect(verifyChanges([{ kind: 'dataflow', op: 'add', id: 'x', label: 'x' }], live).unverifiable).toHaveLength(1)
    expect(verifyChanges([{ kind: 'pipeline', op: 'add', id: 'x', moduleId: cls.id, label: 'x' }], live).failed).toHaveLength(1)
  })
})
