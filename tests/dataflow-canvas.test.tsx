// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DataFlowWorkspace } from '#/builders/DataFlow/DataFlowWorkspace'
import { DataFlowAdapterProvider, DEFAULT_CONFIG, createLocalAdapter, createRemoteAdapter, type DataFlowAdapter } from '#/builders/DataFlow/model/adapter'
import { applyMapping } from '#/builders/DataFlow/model/transform'
import { checkConnection, compatibility, findCycle } from '#/builders/DataFlow/model/validate'
import { layoutNodes } from '#/builders/DataFlow/model/layout'
import type { FieldMapping } from '#/builders/DataFlow/model/types'
import { useDataFlowStore } from '#/stores/collections'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useUiStore } from '#/stores/uiStore'
import { crmFlow, crmModules, crmRecords } from './dataflow-fixtures'
import { resetWorld, WS } from './helpers'

const confirm = vi.hoisted(() => ({ calls: [] as { title: string; message?: string }[], answer: true }))
vi.mock('#/utils/toast', async (orig) => {
  const real = await orig<typeof import('#/utils/toast')>()
  return { ...real, confirmDialog: async (o: { title: string; message?: string }) => { confirm.calls.push(o); return confirm.answer } }
})
vi.mock('#/components/layout/AppLink', () => ({ useGo: () => () => undefined }))

// jsdom has no PointerEvent: without it `button` / `clientX` are dropped from fired pointer events
if (typeof window.PointerEvent === 'undefined') {
  class PointerEventShim extends MouseEvent { constructor(type: string, init: PointerEventInit = {}) { super(type, init) } }
  ;(window as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = PointerEventShim
}

let adapter: DataFlowAdapter

function setup(opts: { mappings?: FieldMapping[] } = {}) {
  resetWorld()
  useModuleStore.getState().setAll(crmModules())
  useRecordStore.getState().setAll(crmRecords())
  useDataFlowStore.getState().setAll([crmFlow()])
  adapter = createLocalAdapter({ initial: { mappings: opts.mappings ?? [] } })
  return render(<DataFlowAdapterProvider adapter={adapter}><DataFlowWorkspace /></DataFlowAdapterProvider>)
}

const node = (id: string) => document.querySelector(`[data-node-id="${id}"]`) as HTMLElement
const row = (key: string) => document.querySelector(`[data-field-target="${key}"]`) as HTMLElement
const expand = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Expand ${name}` }))
const lastToast = () => useUiStore.getState().toasts.at(-1)

/** press a field's output handle without moving: the canvas enters click-to-connect mode */
function startConnect(fieldLabel: string) {
  const h = screen.getByRole('button', { name: `Connect from ${fieldLabel}` })
  fireEvent.pointerDown(h, { button: 0, clientX: 10, clientY: 10 })
  fireEvent.pointerUp(window, { clientX: 10, clientY: 10 })
}

const mapping = (over: Partial<FieldMapping>): FieldMapping => ({
  ...DEFAULT_CONFIG, id: 'fmap_1', workspaceId: WS, source: { moduleId: 'mod_deals', fieldId: 'amount' }, target: { moduleId: 'mod_contacts', fieldId: 'lifetime_value' },
  status: 'active', version: 1, history: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...over,
})

beforeEach(() => { confirm.calls = []; confirm.answer = true; useUiStore.setState({ toasts: [] }) })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('module nodes', () => {
  it('start compact with name, record and field counts, relationships and status', () => {
    setup()
    const contacts = node('mod_contacts')
    expect(contacts.getAttribute('aria-expanded')).toBe('false')
    expect(within(contacts).getByText('Contacts')).toBeTruthy()
    expect(within(contacts).getByTestId('node-stats').textContent).toBe('2 records · 5 fields')
    expect(within(contacts).getByLabelText(/Relationships: 1 out · 1 in/)).toBeTruthy()
    expect(within(contacts).queryByRole('table')).toBeNull()
    expect(contacts.style.width).toBe('248px')
  })

  it('expand in place into a scrollable field table and collapse again', () => {
    setup()
    expand('Deals')
    const deals = node('mod_deals')
    expect(deals.getAttribute('aria-expanded')).toBe('true')
    expect(deals.style.width).toBe('320px')
    const table = within(deals).getByRole('table', { name: 'Deals fields' })
    expect(within(table).getAllByRole('row')).toHaveLength(7)
    const weighted = within(table).getByRole('row', { name: 'Weighted amount' })
    expect(within(weighted).getByLabelText('formula or calculation')).toBeTruthy()
    expect(within(within(table).getByRole('row', { name: 'Amount' })).getByLabelText('0 incoming, 2 outgoing')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Deals' }))
    expect(node('mod_deals').getAttribute('aria-expanded')).toBe('false')
  })

  it('a plain click on a collapsed node expands it and selects it', () => {
    setup()
    const companies = node('mod_companies')
    fireEvent.pointerDown(within(companies).getByText('Companies'), { button: 0, clientX: 5, clientY: 5 })
    fireEvent.pointerUp(window, { clientX: 5, clientY: 5 })
    expect(node('mod_companies').getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('complementary', { name: 'Data flow inspector' }).textContent).toContain('1 active record')
  })

  it('field search filters the table and says when nothing matches', () => {
    setup()
    expand('Deals')
    const search = screen.getByRole('searchbox', { name: 'Search fields in Deals' })
    fireEvent.change(search, { target: { value: 'date' } })
    expect(within(node('mod_deals')).getAllByRole('row').map((r) => r.getAttribute('aria-label'))).toEqual(['Close date'])
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(within(node('mod_deals')).queryAllByRole('row')).toHaveLength(0)
    expect(within(node('mod_deals')).getByText('No fields match')).toBeTruthy()
  })

  it('the global search finds fields, dims other modules and opens the module', () => {
    setup()
    fireEvent.change(screen.getByRole('combobox', { name: 'Search modules and fields' }), { target: { value: 'lifetime' } })
    expect(node('mod_companies').className).toContain('opacity-35')
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('button', { name: /Lifetime value/ }))
    expect(node('mod_contacts').getAttribute('aria-expanded')).toBe('true')
    expect(row('mod_contacts.lifetime_value').className).toContain('bg-primary-soft')
  })
})

describe('connections', () => {
  it('click a source handle, then a target field: a draft mapping is created and opened in the inspector', () => {
    setup()
    expand('Deals')
    expand('Contacts')
    startConnect('Amount')
    expect(document.querySelector('[role="application"]')!.getAttribute('data-connecting')).toBe('click')
    fireEvent.click(row('mod_contacts.lifetime_value'))
    const list = adapter.getMappings()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ source: { moduleId: 'mod_deals', fieldId: 'amount' }, target: { moduleId: 'mod_contacts', fieldId: 'lifetime_value' }, status: 'draft' })
    expect(screen.getByTestId('mapping-title').textContent).toContain('Deals.Amount')
    expect(screen.getByTestId('mapping-status').textContent).toBe('Draft')
    expect(document.querySelector('[data-edge-kind="mapping"]')).toBeTruthy()
  })

  it('drag from a source handle and drop on a target field', () => {
    setup()
    expand('Deals')
    expand('Contacts')
    const target = row('mod_contacts.full_name')
    const orig = document.elementFromPoint
    document.elementFromPoint = () => target
    try {
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Connect from Title' }), { button: 0, clientX: 10, clientY: 10 })
      fireEvent.pointerMove(window, { clientX: 80, clientY: 60 })
      expect(screen.getByRole('status').textContent).toContain('Release to connect')
      fireEvent.pointerUp(window, { clientX: 80, clientY: 60 })
    } finally {
      document.elementFromPoint = orig
    }
    expect(adapter.getMappings()[0]).toMatchObject({ source: { fieldId: 'title' }, target: { fieldId: 'full_name' } })
  })

  it('hovering a collapsed module while connecting expands it', () => {
    vi.useFakeTimers()
    setup()
    expand('Deals')
    startConnect('Amount')
    fireEvent.pointerEnter(node('mod_contacts'))
    expect(node('mod_contacts').getAttribute('aria-expanded')).toBe('false')
    act(() => { vi.advanceTimersByTime(500) })
    expect(node('mod_contacts').getAttribute('aria-expanded')).toBe('true')
  })

  it('edits a mapping in the inspector, saves and activates it', () => {
    setup({ mappings: [mapping({ status: 'draft', version: 0 })] })
    fireEvent.click(screen.getByRole('button', { name: /Deals\.Amount → Contacts\.Lifetime value/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Add value mapping' }))
    fireEvent.change(screen.getByLabelText('Value mapping 1 from'), { target: { value: '900' } })
    fireEvent.change(screen.getByLabelText('Value mapping 1 to'), { target: { value: '1000' } })
    expect(screen.getByText('· unsaved changes')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save & activate' }))
    const m = adapter.getMappings()[0]
    expect(m).toMatchObject({ status: 'active', enabled: true, version: 1 })
    expect(m.valueMap).toEqual([expect.objectContaining({ from: '900', to: '1000' })])
    expect(screen.getByTestId('mapping-status').textContent).toBe('Active')
    expect(adapter.getRuns()[0].message).toContain('Saved version 1 and activated')
  })

  it('switching a mapping off pauses it, and an older version can be restored', () => {
    setup({ mappings: [mapping({ status: 'draft', version: 0 })] })
    adapter.save('fmap_1', { ...DEFAULT_CONFIG, transform: 'round' }, { activate: true })
    adapter.save('fmap_1', { ...DEFAULT_CONFIG, transform: 'uppercase' })
    fireEvent.click(screen.getByRole('button', { name: /Deals\.Amount → Contacts\.Lifetime value/ }))
    fireEvent.click(screen.getByRole('switch', { name: 'Disable mapping' }))
    expect(adapter.getMappings()[0]).toMatchObject({ enabled: false, status: 'paused' })
    fireEvent.click(screen.getByText('History'))
    fireEvent.click(screen.getByRole('button', { name: 'Restore version 1' }))
    expect(adapter.getMappings()[0]).toMatchObject({ version: 3, transform: 'round' })
  })

  it('previews the effect without writing anything', () => {
    setup({ mappings: [mapping({ valueMap: [{ id: 'v', from: '900', to: '1000' }] })] })
    fireEvent.click(screen.getByRole('button', { name: /Deals\.Amount → Contacts\.Lifetime value/ }))
    fireEvent.click(screen.getByText('Preview'))
    fireEvent.click(screen.getByRole('button', { name: 'Run preview' }))
    const p = screen.getByTestId('mapping-preview').textContent!
    expect(p).toContain('2 of 3 source records would write')
    expect(p).toContain('1000')
    expect(p).toContain('skipped: source is empty')
    expect(useRecordStore.getState().records.find((r) => r.id === 'p2')!.data.lifetime_value).toBe(0)
  })

  it('deletes a mapping after warning about its impact', async () => {
    setup({ mappings: [mapping({ history: [{ version: 1, savedAt: '2026-01-01T00:00:00.000Z', config: DEFAULT_CONFIG }] })] })
    fireEvent.click(screen.getByRole('button', { name: /Deals\.Amount → Contacts\.Lifetime value/ }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })) })
    expect(confirm.calls[0].title).toContain('Delete mapping Amount → Lifetime value')
    expect(confirm.calls[0].message).toContain('stops receiving values')
    expect(confirm.calls[0].message).toContain('keep the value already written')
    expect(adapter.getMappings()).toHaveLength(0)
    expect(screen.queryByTestId('mapping-title')).toBeNull()
  })

  it('keeps the mapping when the delete warning is cancelled', async () => {
    setup({ mappings: [mapping({})] })
    confirm.answer = false
    fireEvent.click(screen.getByRole('button', { name: /Deals\.Amount → Contacts\.Lifetime value/ }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })) })
    expect(adapter.getMappings()).toHaveLength(1)
  })
})

describe('invalid connections', () => {
  it('refuses a type mismatch and explains why while hovering', () => {
    setup()
    expand('Deals')
    expand('Contacts')
    startConnect('Close date')
    fireEvent.pointerEnter(row('mod_contacts.lifetime_value'))
    expect(screen.getByRole('status').textContent).toContain('Type mismatch')
    expect(row('mod_contacts.lifetime_value').className).toContain('ea4335')
    fireEvent.click(row('mod_contacts.lifetime_value'))
    expect(adapter.getMappings()).toHaveLength(0)
    expect(lastToast()).toMatchObject({ kind: 'error' })
    expect(lastToast()!.message).toContain('Type mismatch')
  })

  it('refuses writing into a formula field', () => {
    setup()
    expand('Contacts')
    expand('Deals')
    startConnect('Lifetime value')
    fireEvent.click(row('mod_deals.weighted'))
    expect(adapter.getMappings()).toHaveLength(0)
    expect(lastToast()!.message).toContain('calculated or generated')
  })

  it('refuses a connection that closes a loop', () => {
    setup({ mappings: [mapping({})] })
    expand('Contacts')
    expand('Deals')
    startConnect('Lifetime value')
    fireEvent.click(row('mod_deals.amount'))
    expect(adapter.getMappings()).toHaveLength(1)
    expect(lastToast()!.message).toMatch(/Circular flow: Deals\.Amount → Contacts\.Lifetime value → Deals\.Amount/)
  })

  it('Escape cancels a connection in progress', () => {
    setup()
    expand('Deals')
    startConnect('Amount')
    expect(screen.getByRole('status')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('status', () => {
  it('rolls up flows and mappings per module', () => {
    setup({ mappings: [mapping({ status: 'draft', version: 0, target: { moduleId: 'mod_companies', fieldId: 'revenue' } })] })
    const status = (id: string) => within(node(id)).getByTestId('node-status').getAttribute('data-status')
    expect(status('mod_deals')).toBe('active')
    expect(status('mod_invoices')).toBe('active')
    expect(status('mod_companies')).toBe('paused')
    expect(status('mod_contacts')).toBe('idle')
    act(() => { useDataFlowStore.getState().update('flow_inv', { enabled: false }) })
    expect(status('mod_invoices')).toBe('paused')
  })

  it('a mapping that became invalid shows as an error on the node, the edge and in the inspector', () => {
    setup({ mappings: [mapping({ target: { moduleId: 'mod_deals', fieldId: 'weighted' }, source: { moduleId: 'mod_contacts', fieldId: 'lifetime_value' } })] })
    expect(within(node('mod_contacts')).getByTestId('node-status').getAttribute('data-status')).toBe('error')
    fireEvent.click(screen.getByRole('button', { name: /Contacts\.Lifetime value → Deals\.Weighted amount/ }))
    expect(screen.getByTestId('mapping-status').textContent).toBe('Error')
    expect(screen.getByRole('complementary', { name: 'Data flow inspector' }).textContent).toContain('calculated or generated')
    expect(document.querySelector('[data-edge-kind="mapping"]')!.getAttribute('aria-label')).toContain('(has problems)')
  })

  it('draws the four line kinds with a legend that hides them', () => {
    setup({ mappings: [mapping({})] })
    expand('Deals')
    const kinds = () => [...new Set([...document.querySelectorAll('[data-edge-kind]')].map((e) => e.getAttribute('data-edge-kind')))].sort()
    expect(kinds()).toEqual(['automation', 'calculation', 'mapping', 'relationship'])
    fireEvent.click(screen.getByRole('button', { name: /Relationship/, pressed: true }))
    expect(kinds()).toEqual(['automation', 'calculation', 'mapping'])
  })
})

describe('model', () => {
  const mods = crmModules()
  const ctx = { modules: mods, mappings: [] as FieldMapping[], calcDeps: [] as [string, string][] }

  it('classifies type compatibility', () => {
    expect(compatibility('currency', 'number')).toBe('same')
    expect(compatibility('shortText', 'number')).toBe('coerce')
    expect(compatibility('date', 'currency')).toBe('mismatch')
    expect(compatibility('password', 'shortText')).toBe('mismatch')
  })

  it('warns on coercion and on a second mapping into the same target', () => {
    const r = checkConnection({ moduleId: 'mod_contacts', fieldId: 'full_name' }, { moduleId: 'mod_deals', fieldId: 'amount' }, { ...ctx, mappings: [mapping({ target: { moduleId: 'mod_deals', fieldId: 'amount' }, source: { moduleId: 'mod_companies', fieldId: 'revenue' } })] })
    expect(r.ok).toBe(true)
    expect(r.warnings.join(' ')).toMatch(/converted/)
    expect(r.warnings.join(' ')).toMatch(/already receives another mapping/)
  })

  it('finds loops through calculation dependencies', () => {
    expect(findCycle('a', 'b', [['b', 'c'], ['c', 'a']])).toEqual(['b', 'c', 'a', 'b'])
    expect(findCycle('a', 'b', [['b', 'c']])).toBeNull()
    const r = checkConnection({ moduleId: 'mod_deals', fieldId: 'weighted' }, { moduleId: 'mod_deals', fieldId: 'amount' }, { ...ctx, calcDeps: [['mod_deals.amount', 'mod_deals.weighted']] })
    expect(r.errors.join(' ')).toMatch(/Circular flow/)
  })

  it('applies value map, transformation, null handling and conflict policy in order', () => {
    const cfg = { ...DEFAULT_CONFIG, valueMap: [{ id: 'v', from: 'Lead', to: 'prospect' }], transform: 'uppercase' as const }
    const status = mods[1].fields.find((f) => f.id === 'status')
    expect(applyMapping(cfg, status, 'lead')).toMatchObject({ action: 'write', value: 'PROSPECT' })
    expect(applyMapping({ ...DEFAULT_CONFIG, nullHandling: 'default', defaultValue: 'n/a' }, undefined, '')).toMatchObject({ action: 'write', value: 'n/a' })
    expect(applyMapping({ ...DEFAULT_CONFIG, nullHandling: 'clear' }, undefined, null)).toMatchObject({ action: 'clear' })
    expect(applyMapping({ ...DEFAULT_CONFIG, conflictPolicy: 'only_if_empty' }, undefined, 'x', 'existing')).toMatchObject({ action: 'skip' })
    expect(applyMapping({ ...DEFAULT_CONFIG, transform: 'to_number' }, undefined, 'abc')).toMatchObject({ action: 'skip' })
  })

  it('lays out connected modules in columns that fit their real size', () => {
    const pos = layoutNodes(['a', 'b', 'c', 'x'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }], (id) => (id === 'b' ? { w: 320, h: 400 } : { w: 248, h: 104 }))
    expect(pos.a.x).toBeLessThan(pos.b.x)
    expect(pos.c.x).toBeGreaterThanOrEqual(pos.b.x + 320)
    expect(pos.x.y).toBeGreaterThanOrEqual(pos.b.y + 400)
  })
})

describe('canvas on the server adapter', () => {
  const stored = { id: 'fmap_srv', workspaceId: WS, name: 'Amount to lifetime value', version: 2, enabled: false, source: { objectId: 'mod_deals', fieldId: 'amount' }, target: { objectId: 'mod_contacts', fieldId: 'lifetime_value' }, path: [], trigger: { type: 'record.created_or_updated' }, conditions: [], value: { kind: 'copy' }, nullHandling: { mode: 'skip' }, conflictPolicy: 'overwrite', onMissingTarget: 'skip', onMultipleTargets: 'all' }
  const mount = async (call: (body: Record<string, unknown>) => Promise<unknown>) => {
    resetWorld()
    useModuleStore.getState().setAll(crmModules())
    useRecordStore.getState().setAll(crmRecords())
    useDataFlowStore.getState().setAll([])
    const a = createRemoteAdapter({ workspaceId: WS, call: call as never, modules: () => useModuleStore.getState().modules, fallback: () => createLocalAdapter(), unavailable: (e) => (e as Error).message })
    render(<DataFlowAdapterProvider adapter={a}><DataFlowWorkspace /></DataFlowAdapterProvider>)
    await act(async () => { await a.load() })
    return a
  }

  it('says mappings stay in this browser when the server cannot be used', async () => {
    await mount(async () => { throw new Error('Supabase is not configured') })
    expect(screen.getByText(/Field mappings are saved in this browser only/)).toBeTruthy()
    expect(screen.getByText(/Supabase is not configured/)).toBeTruthy()
  })

  it('shows a stored definition as a draft and dry-runs it in the engine from the inspector', async () => {
    const bodies: Record<string, unknown>[] = []
    const call = async (body: Record<string, unknown>) => {
      bodies.push(body)
      switch (body.op) {
        case 'list': return { ok: true, flows: [stored] }
        case 'versions': return { ok: true, versions: [{ version: 2, name: stored.name, def: stored, op: 'update', restoredFrom: null, at: '2026-12-14T10:00:00Z' }, { version: 1, name: stored.name, def: stored, op: 'create', restoredFrom: null, at: '2026-12-13T10:00:00Z' }] }
        case 'runs': return { ok: true, runs: [] }
        case 'dryRun': return { ok: true, runs: [{ id: 'r', workspaceId: WS, flowId: 'fmap_srv', flowVersion: 2, eventId: 'e', idempotencyKey: 'k', sourceRecordId: String(body.recordId), sourceVersion: 1, status: 'dry_run', depth: 0, attempts: 1, dryRun: true, changes: [{ objectId: 'mod_contacts', recordId: 'p1', fieldId: 'lifetime_value', before: 0, after: 900 }], startedAt: '', finishedAt: '' }], validation: { ok: true, errors: [], warnings: [] } }
        default: throw new Error(`unexpected ${String(body.op)}`)
      }
    }
    await mount(call)
    fireEvent.click(screen.getByRole('button', { name: /Deals\.Amount → Contacts\.Lifetime value/ }))
    expect(screen.getByTestId('mapping-status').textContent).toBe('Draft')
    expect(screen.getByText('Version 2')).toBeTruthy()
    fireEvent.click(screen.getByText('Preview'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Test in engine' })) })
    expect(screen.getByTestId('engine-dry-run').textContent).toContain('would write 0 → 900')
    const dry = bodies.filter((b) => b.op === 'dryRun')
    expect(dry.length).toBeGreaterThan(0)
    expect(dry[0]).toMatchObject({ workspaceId: WS, flow: { id: 'fmap_srv', source: { objectId: 'mod_deals', fieldId: 'amount' } } })
    expect(bodies.some((b) => b.op === 'save' || b.op === 'activate')).toBe(false)
  })
})
