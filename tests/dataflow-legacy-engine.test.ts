import { beforeEach, describe, expect, it } from 'vitest'
import type { DataFlowLink } from '#/types'
import { handleFlowEvent, executeFlow, runFlowNow, MAX_FLOW_DEPTH } from '#/services/dataFlowEngine'
import { useDataFlowStore, useRunStore } from '#/stores/collections'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { crmFlow, crmModules, crmRecords } from './dataflow-fixtures'
import { rec } from './engine-fixtures'
import { resetWorld, WS } from './helpers'

/**
 * The module-level data flow engine (src/services/dataFlowEngine.ts) now runs `update_linked` on the shared engine
 * (src/engine/dataflow). These tests pin the behaviour people rely on: run logs, loop protection, duplicate events, and the
 * re-linking fix (the record a link moved away from is recomputed) on the same code the database tests exercise.
 */
const T = '2026-01-01T00:00:00.000Z'
const copyRevenue = (over: Partial<DataFlowLink> = {}): DataFlowLink => ({
  id: 'flow_rev', workspaceId: WS, name: 'Contact value to company', enabled: true, sourceModuleId: 'mod_contacts', targetModuleId: 'mod_companies',
  trigger: { type: 'record_updated' }, conditions: [],
  action: { type: 'update_linked', mappings: [], defaults: {}, linkField: { side: 'source', fieldId: 'company' }, sets: [{ id: 's1', mode: 'copy', sourceFieldId: 'lifetime_value', targetFieldId: 'revenue' }] },
  createdAt: T, updatedAt: T, ...over,
})
const get = (id: string) => useRecordStore.getState().records.find((r) => r.id === id)!
const tick = () => new Promise((r) => setTimeout(r, 0))
const runs = () => useRunStore.getState().runs.filter((r) => r.kind === 'dataflow')
const edit = async (id: string, patch: Record<string, unknown>) => {
  const previous = get(id)
  useRecordStore.getState().update(id, patch)
  handleFlowEvent({ type: 'updated', record: get(id), previous, depth: 0, eventId: `evt_${id}_${Math.random()}` })
  await tick()
}

describe('module data flows on the shared engine', () => {
  beforeEach(() => {
    resetWorld()
    useModuleStore.getState().setAll(crmModules())
    useRecordStore.getState().setAll([...crmRecords(), rec('mod_companies', 'c2', { name: 'Globex', industry: 'retail', revenue: 7 })])
    useDataFlowStore.getState().setAll([copyRevenue()])
  })

  it('update_linked copies the source value into the linked record and logs a successful run', async () => {
    await edit('p1', { lifetime_value: 9000 })
    expect(get('c1').data.revenue).toBe(9000)
    expect(runs()[0]).toMatchObject({ status: 'success' })
    expect(runs()[0].message).toMatch(/Updated 1 linked Companies record/)
  })

  it('re-linking: the old company is cleared, the new one gets the value', async () => {
    useRecordStore.getState().update('c1', { revenue: 5400 }) // the value Ada's record gave Acme
    await edit('p1', { company: 'c2' })
    expect(get('c2').data.revenue).toBe(5400)
    expect(get('c1').data.revenue ?? null).toBeNull() // outdated value removed: nothing feeds Acme any more
  })

  it('re-linking leaves a hand-edited old value alone', async () => {
    useRecordStore.getState().update('c1', { revenue: 1 })
    await edit('p1', { company: 'c2' })
    expect(get('c1').data.revenue).toBe(1)
    expect(get('c2').data.revenue).toBe(5400)
  })

  it('the same event delivered twice runs the flow once', async () => {
    useRecordStore.getState().update('p1', { lifetime_value: 11 })
    const e = { type: 'updated' as const, record: get('p1'), previous: { ...get('p1'), data: { ...get('p1').data, lifetime_value: 5400 } }, depth: 0, eventId: 'evt_same' }
    handleFlowEvent(e)
    handleFlowEvent(e)
    await tick()
    expect(runs().filter((r) => r.workflowId === 'flow_rev')).toHaveLength(1)
  })

  it('a record with no linked target is logged as skipped, not as an error', async () => {
    await edit('p2', { lifetime_value: 3 })
    expect(runs()[0]).toMatchObject({ status: 'skipped' })
  })

  it('loop protection stops a flow that is already too deep', async () => {
    expect(await executeFlow(copyRevenue(), get('p1'), MAX_FLOW_DEPTH)).toBe(false)
    expect(runs()[0]).toMatchObject({ status: 'error' })
    expect(runs()[0].message).toMatch(/loop protection/)
  })

  it('"run on existing records" applies the flow to every source record', async () => {
    const res = await runFlowNow(copyRevenue())
    expect(res.total).toBe(2)
    expect(get('c1').data.revenue).toBe(5400)
  })

  it('conditions still decide whether a flow runs', async () => {
    useDataFlowStore.getState().setAll([copyRevenue({ conditions: [{ id: 'c', fieldId: 'status', op: 'equals', value: 'lead' }] as never })])
    await edit('p1', { lifetime_value: 1 })
    expect(get('c1').data.revenue).toBe(120000)
    expect(runs()[0]).toMatchObject({ status: 'skipped' })
  })

  it('create_linked (not expressible in the shared engine) keeps working through the same entry point', async () => {
    useDataFlowStore.getState().setAll([crmFlow()])
    await edit('d2', { stage: 'won' })
    const invoices = () => useRecordStore.getState().records.filter((r) => r.moduleId === 'mod_invoices')
    expect(invoices()).toHaveLength(1)
    expect(invoices()[0].data).toMatchObject({ total: 900, deal: 'd2' })
    await edit('d2', { amount: 3000, stage: 'open' })
    await edit('d2', { stage: 'won' })
    expect(invoices()).toHaveLength(1) // updated, not duplicated
    expect(invoices()[0].data.total).toBe(3000)
  })

  it('link_records matches by value and links through the shared operation (and does not link twice)', async () => {
    useRecordStore.getState().setAll([...useRecordStore.getState().records, rec('mod_companies', 'c3', { name: 'Alan Turing' })])
    const link: DataFlowLink = { ...copyRevenue(), id: 'flow_link', action: { type: 'link_records', mappings: [], defaults: {}, sets: [], linkField: { side: 'source', fieldId: 'company' }, matchSourceFieldId: 'full_name', matchTargetFieldId: 'name' } }
    expect(await executeFlow(link, get('p2'))).toBe(true)
    expect(get('p2').data.company).toBe('c3')
    expect(runs()[0].message).toMatch(/Linked to 1 Companies record/)
    expect(await executeFlow(link, get('p2'))).toBe(true)
    expect(runs()[0].message).toMatch(/Already linked/)
    const noMatch = await executeFlow(link, get('p1'))
    expect(noMatch).toBe(false)
    expect(runs()[0]).toMatchObject({ status: 'skipped' })
  })
})
