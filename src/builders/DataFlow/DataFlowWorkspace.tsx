import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { format } from 'date-fns'
import { ArrowRight, ChevronsDownUp, ChevronsUpDown, Moon, Search, Sigma, Sun, X } from 'lucide-react'
import type { DataFlowLink, ID } from '#/types'
import { useDataFlows, useModules, usePerms, useRecords, useWsId } from '#/hooks/useData'
import { useRunStore } from '#/stores/collections'
import { useEngineStore } from '#/stores/engineStore'
import { useTheme } from '#/stores/themeStore'
import { deleteFlow, duplicateFlow, saveFlow, setFlowEnabled, setNodePositions } from '#/services/dataFlowService'
import { MAX_FLOW_DEPTH, runFlowNow } from '#/services/dataFlowEngine'
import { FLOW_ACTIONS, actionMeta, flowSummary, newFlow, relationEdges } from '#/utils/dataflow'
import { confirmDialog, toast } from '#/utils/toast'
import { Button } from '#/components/ui/Button'
import { Modal } from '#/components/ui/Modal'
import { Field, Select, Switch } from '#/components/ui/controls'
import { Badge, EmptyState, Notice, Tabs } from '#/components/ui/misc'
import { Icon } from '#/components/ui/Icon'
import { useGo } from '#/components/layout/AppLink'
import type { Calculation } from '#/engine/schema'
import { DataFlowCanvas, type CanvasHandle, type CanvasSelection } from './DataFlowCanvas'
import { FlowEditor } from './FlowEditor'
import { MappingInspector, STATUS_TONE } from './MappingInspector'
import { STATUS_META } from './ModuleNode'
import type { Pt } from './geometry'
import { useDataFlowAdapter, useDataFlowAdapterStatus, useFieldMappings, useMappingRuns, useWorkspaceMappingRuns } from './model/adapter'
import { buildCanvasGraph, calculationDeps, searchGraph, type SearchHit } from './model/graph'
import { COMPACT_H, COMPACT_W, MAX_ROWS, layoutNodes, nodeSize } from './model/layout'
import type { FieldMapping, FieldRef, MappingConfig } from './model/types'
import { checkConnection, refKey, type CheckContext } from './model/validate'

type Tab = 'canvas' | 'runs'

const NO_CALCS: Calculation[] = []

function RunLog() {
  const ws = useWsId()
  const runs = useRunStore((s) => s.runs)
  const mappingRuns = useWorkspaceMappingRuns(ws)
  const list = useMemo(() => runs.filter((r) => r.workspaceId === ws && r.kind === 'dataflow').slice(0, 300), [runs, ws])
  const tone = { success: '#34a853', skipped: '#9aa0a6', error: '#ea4335' }
  const clear = async () => {
    if (!(await confirmDialog({ title: 'Clear data flow runs?', message: 'Removes the data flow entries from this workspace’s run log. Workflow runs are kept.', confirmLabel: 'Clear', danger: true }))) return
    const st = useRunStore.getState()
    st.setAll(st.runs.filter((r) => !(r.workspaceId === ws && r.kind === 'dataflow')))
    toast.success('Data flow runs cleared')
  }
  return (
    <div className="space-y-3">
      <Notice tone="warning"><strong>Data flows only run while Zedue is open in a browser tab.</strong> Records changed elsewhere or while the app is closed are not picked up by a flow. Use “Run on existing records” in a flow to catch up.</Notice>
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted">Latest {list.length} run{list.length === 1 ? '' : 's'} · also listed in the Workflows run log</span>
        <Button size="sm" variant="ghost" className="ml-auto" icon="Trash2" disabled={!list.length} onClick={clear}>Clear log</Button>
      </div>
      {list.length === 0 ? <EmptyState icon="History" title="No data flow runs yet" description="When a flow runs — automatically or with “Run on existing records” — it is recorded here." /> : (
        <div className="scroll-thin overflow-x-auto rounded-xl border border-line">
          <table className="w-full text-[13px]">
            <thead className="bg-subtle/70 text-xs text-muted"><tr><th className="px-3 py-2 text-left">When</th><th className="px-3 py-2 text-left">Flow</th><th className="px-3 py-2 text-left">Status</th><th className="px-3 py-2 text-left">Details</th></tr></thead>
            <tbody>{list.map((r) => (
              <tr key={r.id} className="border-t border-line align-top">
                <td className="px-3 py-2 whitespace-nowrap text-muted">{format(new Date(r.at), 'MMM d, HH:mm:ss')}</td>
                <td className="px-3 py-2 font-medium">{r.workflowName.replace(/^Data flow: /, '')}</td>
                <td className="px-3 py-2"><Badge color={tone[r.status]}>{r.status}</Badge></td>
                <td className="px-3 py-2">{r.message}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {mappingRuns.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">Field mapping activity</h3>
          <ul className="divide-y divide-line rounded-xl border border-line text-[13px]">
            {mappingRuns.slice(0, 200).map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-3 py-2">
                <span className="size-2 rounded-full" style={{ background: tone[r.status] }} />
                <span className="min-w-0 flex-1">{r.message}</span>
                <span className="text-xs whitespace-nowrap text-muted">{format(new Date(r.at), 'MMM d, HH:mm:ss')}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function NewFlowDialog({ open, source, onClose, onCreate }: { open: boolean; source?: ID; onClose: () => void; onCreate: (s: ID, t: ID) => void }) {
  const modules = useModules()
  const [s, setS] = useState('')
  const [t, setT] = useState('')
  const sv = s || source || modules[0]?.id || ''
  const tv = t || modules.find((m) => m.id !== sv)?.id || modules[0]?.id || ''
  const close = () => { setS(''); setT(''); onClose() }
  return (
    <Modal open={open} onClose={close} title="New automation" description="Pick the module that triggers the automation and the module it acts on. They can be the same module."
      footer={<><Button variant="ghost" onClick={close}>Cancel</Button><Button variant="primary" disabled={!sv || !tv} onClick={() => { onCreate(sv, tv); setS(''); setT('') }}>Continue</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Source module" hint="Its records trigger the flow"><Select value={sv} onChange={(e) => setS(e.target.value)}>{modules.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
        <Field label="Target module" hint="Where the action happens"><Select value={tv} onChange={(e) => setT(e.target.value)}>{modules.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
      </div>
    </Modal>
  )
}

interface Props {
  /** limit the canvas to one module and the modules it is connected to (module settings tab) */
  focusModuleId?: ID
}

const defaultPos = (i: number): Pt => ({ x: 56 + (i % 4) * (COMPACT_W + 96), y: 56 + Math.floor(i / 4) * (COMPACT_H + 72) })

export function DataFlowWorkspace({ focusModuleId }: Props) {
  const ws = useWsId()
  const go = useGo()
  const modules = useModules()
  const flows = useDataFlows()
  const records = useRecords()
  const perms = usePerms()
  const canEdit = perms.can('manageWorkflows')
  const canvas = useRef<CanvasHandle>(null)
  const adapter = useDataFlowAdapter()
  const store = useDataFlowAdapterStatus()
  const allMappings = useFieldMappings(ws)
  const docs = useEngineStore((s) => s.docs)
  const calcs = useMemo(() => docs.find((d) => d.id === ws)?.calculations ?? NO_CALCS, [docs, ws])
  const theme = useTheme((s) => s.resolved)
  const toggleTheme = useTheme((s) => s.toggle)

  const [tab, setTab] = useState<Tab>('canvas')
  const [selection, setSelection] = useState<CanvasSelection | null>(null)
  const [selectedNodes, setSelectedNodes] = useState<Set<ID>>(new Set())
  const [expanded, setExpanded] = useState<Set<ID>>(new Set())
  const [draft, setDraft] = useState<DataFlowLink | null>(null)
  const [dialog, setDialog] = useState<{ source?: ID } | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [focus, setFocus] = useState<{ moduleId: ID; fieldId?: string } | null>(null)

  const rels = useMemo(() => relationEdges(modules), [modules])
  const recordCounts = useMemo(() => {
    const c: Record<ID, number> = {}
    for (const r of records) c[r.moduleId] = (c[r.moduleId] ?? 0) + 1
    return c
  }, [records])
  const calcDeps = useMemo(() => calculationDeps(modules, calcs), [modules, calcs])

  const focusing = !!focusModuleId && !showAll && modules.some((m) => m.id === focusModuleId)
  const visibleIds = useMemo(() => {
    if (!focusing) return new Set(modules.map((m) => m.id))
    const s = new Set<ID>([focusModuleId!])
    const link = (a: ID, b: ID) => { if (a === focusModuleId) s.add(b); if (b === focusModuleId) s.add(a) }
    for (const f of flows) link(f.sourceModuleId, f.targetModuleId)
    for (const r of rels) link(r.fromId, r.toId)
    for (const m of allMappings) link(m.source.moduleId, m.target.moduleId)
    return s
  }, [focusing, focusModuleId, modules, flows, rels, allMappings])
  const shownModules = useMemo(() => modules.filter((m) => visibleIds.has(m.id)), [modules, visibleIds])
  const shownFlows = useMemo(() => {
    const list = flows.filter((f) => visibleIds.has(f.sourceModuleId) && visibleIds.has(f.targetModuleId))
    return draft && !list.some((f) => f.id === draft.id) ? [...list, draft] : list
  }, [flows, visibleIds, draft])
  const shownRels = useMemo(() => rels.filter((r) => visibleIds.has(r.fromId) && visibleIds.has(r.toId)), [rels, visibleIds])
  const mappings = useMemo(() => allMappings.filter((m) => visibleIds.has(m.source.moduleId) && visibleIds.has(m.target.moduleId)), [allMappings, visibleIds])

  const graph = useMemo(
    () => buildCanvasGraph({ modules: shownModules, recordCounts, flows: shownFlows, rels: shownRels, mappings, calcDeps }),
    [shownModules, recordCounts, shownFlows, shownRels, mappings, calcDeps],
  )
  const ctx: CheckContext = useMemo(() => ({ modules, mappings: allMappings, calcDeps: calcDeps.map((d): [string, string] => [d.from, d.to]) }), [modules, allMappings, calcDeps])
  const check = useCallback((s: FieldRef, t: FieldRef) => checkConnection(s, t, ctx), [ctx])

  const positions = useMemo(() => {
    const out: Record<ID, Pt> = {}
    modules.forEach((m, i) => { out[m.id] = m.flowPos ?? defaultPos(i) })
    return out
  }, [modules])

  const hits = useMemo(() => searchGraph(graph.nodes, query), [graph.nodes, query])
  const matchIds = useMemo(() => (query.trim() ? new Set(hits.map((h) => h.moduleId)) : null), [hits, query])

  const modName = (id: ID) => modules.find((m) => m.id === id)?.name ?? 'Deleted module'
  const fieldName = (r: FieldRef | { moduleId: ID; fieldId?: string }) => modules.find((m) => m.id === r.moduleId)?.fields.find((f) => f.id === r.fieldId)?.label ?? '?'
  const selFlow = selection?.kind === 'flow' ? (draft?.id === selection.id ? draft : flows.find((f) => f.id === selection.id)) : undefined
  const selRel = selection?.kind === 'rel' ? rels.find((r) => r.id === selection.id) : undefined
  const selNode = selection?.kind === 'node' && selectedNodes.size <= 1 ? modules.find((m) => m.id === selection.id) : undefined
  const selMapping = selection?.kind === 'mapping' ? allMappings.find((m) => m.id === selection.id) : undefined
  const selCalc = selection?.kind === 'calc' ? calcDeps.find((d) => d.id === selection.id) : undefined
  const mappingRuns = useMappingRuns(selMapping?.id)

  // a selection whose backing entity disappeared (deleted elsewhere) falls back to the overview
  useEffect(() => {
    if (selection?.kind === 'mapping' && !selMapping) setSelection(null)
  }, [selection, selMapping])

  const toggleExpand = useCallback((id: ID, value?: boolean) => {
    setExpanded((cur) => {
      const want = value ?? !cur.has(id)
      if (want === cur.has(id)) return cur
      const n = new Set(cur)
      if (want) n.add(id)
      else n.delete(id)
      return n
    })
  }, [])

  const select = (s: CanvasSelection | null) => {
    if (draft && s?.id !== draft.id) setDraft(null)
    setSelection(s)
  }
  const startFlow = (sId: ID, tId: ID) => {
    if (!canEdit) return toast.warning('You can’t edit data flows', 'Your role does not include managing workflows.')
    const s = modules.find((m) => m.id === sId)
    const t = modules.find((m) => m.id === tId)
    if (!s || !t) return
    const f = newFlow(ws, s, t)
    setDraft(f)
    setSelection({ kind: 'flow', id: f.id })
    setDialog(null)
    setTab('canvas')
  }

  const sizeOf = (id: ID) => {
    const m = modules.find((x) => x.id === id)
    return nodeSize(expanded.has(id), Math.min(MAX_ROWS, m?.fields.length ?? 0))
  }
  const arrange = () => {
    if (!shownModules.length) return
    const edges = graph.edges.filter((e) => e.from.moduleId !== e.to.moduleId).map((e) => ({ from: e.from.moduleId, to: e.to.moduleId }))
    const ids = selectedNodes.size > 1 ? shownModules.filter((m) => selectedNodes.has(m.id)).map((m) => m.id) : shownModules.map((m) => m.id)
    const pos = layoutNodes(ids, edges, sizeOf)
    if (selectedNodes.size > 1) {
      // keep a partial layout where the selection already was
      const minX = Math.min(...ids.map((i) => positions[i].x))
      const minY = Math.min(...ids.map((i) => positions[i].y))
      for (const i of ids) pos[i] = { x: pos[i].x - 56 + minX, y: pos[i].y - 56 + minY }
    }
    setNodePositions(pos)
    setTimeout(() => canvas.current?.fit(), 80)
    toast.success(selectedNodes.size > 1 ? 'Selected modules arranged' : 'Modules arranged', 'Laid out left to right following the lines.')
  }
  const setAllExpanded = (v: boolean) => {
    const ids = selectedNodes.size > 1 ? [...selectedNodes] : shownModules.map((m) => m.id)
    setExpanded((cur) => { const n = new Set(cur); for (const i of ids) { if (v) n.add(i); else n.delete(i) } return n })
  }

  const removeFlow = async (f: DataFlowLink) => {
    if (!(await confirmDialog({ title: `Delete “${f.name}”?`, message: 'The flow stops running. Records it already created or changed are kept.', confirmLabel: 'Delete flow', danger: true }))) return
    deleteFlow(f.id)
    setSelection(null)
    toast.success('Flow deleted')
  }
  const runNow = async (f: DataFlowLink) => {
    if (!(await confirmDialog({ title: 'Run on existing records?', message: `Applies “${f.name}” to every active record in ${modName(f.sourceModuleId)} now, creating or updating records in ${modName(f.targetModuleId)} as the flow says.`, confirmLabel: 'Run now' }))) return
    const res = await runFlowNow(f)
    if (res.total === 0) toast.info('Nothing to run on', `${modName(f.sourceModuleId)} has no active records.`)
    else toast.success(`Ran on ${res.ran} of ${res.total} record${res.total === 1 ? '' : 's'}`, 'Records that fail the conditions are logged as skipped.')
  }

  // ---- field mappings ------------------------------------------------------------------------------------------
  const connectFields = (s: FieldRef, t: FieldRef) => {
    if (!canEdit) return
    const m = adapter.create({ workspaceId: ws, source: s, target: t })
    if (!m) return
    setDraft(null)
    setSelection({ kind: 'mapping', id: m.id })
    toast.success('Fields connected', `${modName(s.moduleId)}.${fieldName(s)} → ${modName(t.moduleId)}.${fieldName(t)} is a draft. Configure it, then activate.`)
  }
  const serverTest = (m: FieldMapping) => async (cfg: MappingConfig) => {
    const ids = records.filter((r) => r.moduleId === m.source.moduleId && !r.deletedAt && !r.archived).slice(0, 5).map((r) => r.id)
    const rows = await adapter.dryRun!(m.id, cfg, ids)
    const writes = rows.filter((r) => r.outcome === 'write').length
    const errors = rows.filter((r) => r.outcome === 'error').length
    adapter.log({ mappingId: m.id, workspaceId: ws, kind: 'preview', status: errors ? 'error' : 'success', message: `Engine dry run: ${writes} of ${rows.length} records would write${errors ? `, ${errors} failed` : ''} (nothing written)` })
    return rows
  }
  const impactOf = (m: FieldMapping): string[] => {
    const t = refKey(m.target)
    const out: string[] = []
    const filled = records.filter((r) => r.moduleId === m.target.moduleId && r.data[m.target.fieldId] !== undefined && r.data[m.target.fieldId] !== null && r.data[m.target.fieldId] !== '').length
    if (m.status === 'active') out.push(`${modName(m.target.moduleId)}.${fieldName(m.target)} stops receiving values from ${modName(m.source.moduleId)}.${fieldName(m.source)}.`)
    if (filled) out.push(`${filled} record${filled === 1 ? '' : 's'} keep the value already written (nothing is cleared).`)
    const chained = allMappings.filter((x) => x.id !== m.id && refKey(x.source) === t)
    if (chained.length) out.push(`${chained.length} other mapping${chained.length === 1 ? '' : 's'} read this target field and will stop getting updates through it.`)
    const calc = calcDeps.filter((d) => d.from === t)
    if (calc.length) out.push(`${calc.length} calculation${calc.length === 1 ? '' : 's'} depend on this target field (${[...new Set(calc.map((c) => c.label))].join(', ')}).`)
    if (m.history.length) out.push(`${m.history.length} saved version${m.history.length === 1 ? '' : 's'} and the run log are deleted with it.`)
    return out
  }
  const removeMapping = async (m: FieldMapping) => {
    const impact = impactOf(m)
    const ok = await confirmDialog({
      title: `Delete mapping ${fieldName(m.source)} → ${fieldName(m.target)}?`,
      message: impact.length ? `Impact:\n• ${impact.join('\n• ')}` : 'This draft has never run. Nothing else depends on it.',
      confirmLabel: 'Delete mapping',
      danger: true,
    })
    if (!ok) return
    adapter.remove(m.id)
    setSelection(null)
    toast.success('Mapping deleted')
  }

  const pickHit = (h: SearchHit) => {
    setFocus({ moduleId: h.moduleId, fieldId: h.fieldId })
    if (h.fieldId) toggleExpand(h.moduleId, true)
    setSelectedNodes(new Set([h.moduleId]))
    setSelection({ kind: 'node', id: h.moduleId })
    setSearchOpen(false)
    requestAnimationFrame(() => canvas.current?.centerOn(h.moduleId))
  }

  const runCount = useRunStore((s) => s.runs).filter((r) => r.workspaceId === ws && r.kind === 'dataflow').length

  if (modules.length === 0) {
    return <EmptyState icon="Network" title="No modules to connect yet" description="Data flows connect modules. Create a module (or install a template) first." action={<><Button variant="primary" icon="Plus" onClick={() => go('/modules')}>Go to modules</Button><Button onClick={() => go('/templates')}>Browse templates</Button></>} />
  }

  const panelHeight = 'clamp(460px, calc(100vh - 290px), 920px)'
  const multi = selectedNodes.size > 1

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'canvas', label: 'Canvas', icon: 'Network' }, { id: 'runs', label: 'Run log', icon: 'History', count: runCount || undefined }]} />
        {tab === 'canvas' && (
          <div className="flex min-w-0 basis-full flex-wrap items-center justify-end gap-2 sm:flex-1 sm:basis-auto">
            <div className="relative min-w-[160px] flex-1 sm:w-64 sm:flex-none">
              <Search size={13} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
              <input
                type="search"
                role="combobox"
                aria-expanded={searchOpen && hits.length > 0}
                aria-controls="dataflow-search-results"
                aria-label="Search modules and fields"
                placeholder="Search modules and fields"
                value={query}
                onChange={(e) => { setQuery(e.target.value); setSearchOpen(true); if (!e.target.value) setFocus(null) }}
                onFocus={() => setSearchOpen(true)}
                onBlur={() => setTimeout(() => setSearchOpen(false), 150)}
                onKeyDown={(e) => { if (e.key === 'Enter' && hits[0]) pickHit(hits[0]); if (e.key === 'Escape') { setQuery(''); setFocus(null) } }}
                className="h-8 w-full rounded-lg border border-line bg-surface pr-7 pl-8 text-[13px] outline-none placeholder:text-muted focus:border-primary"
              />
              {query && <button type="button" aria-label="Clear search" className="absolute top-1/2 right-2 -translate-y-1/2 text-muted hover:text-fg" onClick={() => { setQuery(''); setFocus(null) }}><X size={13} /></button>}
              {searchOpen && query.trim() && (
                <ul id="dataflow-search-results" role="listbox" className="scroll-thin absolute top-full right-0 left-0 z-40 mt-1 max-h-72 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-pop">
                  {hits.length === 0 ? <li className="px-2 py-1.5 text-[12px] text-muted">No modules or fields match</li> : hits.map((h) => (
                    <li key={`${h.moduleId}.${h.fieldId ?? ''}`} role="option" aria-selected={false}>
                      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pickHit(h)} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-subtle">
                        <Icon name={h.fieldId ? 'Rows3' : 'Box'} size={13} />
                        <span className="min-w-0 flex-1 truncate">{h.label}</span>
                        <span className="truncate text-[11px] text-muted">{h.sub}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {focusModuleId && <Button size="sm" variant="ghost" icon={showAll ? 'EyeOff' : 'Eye'} onClick={() => setShowAll((v) => !v)}>{showAll ? 'Only connected' : 'Show all'}</Button>}
            <div className="flex items-center rounded-lg border border-line bg-surface p-0.5">
              <button type="button" title={multi ? 'Expand selected modules' : 'Expand all modules'} aria-label="Expand all" onClick={() => setAllExpanded(true)} className="inline-flex size-7 items-center justify-center rounded-md text-muted hover:bg-subtle hover:text-fg"><ChevronsUpDown size={14} /></button>
              <button type="button" title={multi ? 'Collapse selected modules' : 'Collapse all modules'} aria-label="Collapse all" onClick={() => setAllExpanded(false)} className="inline-flex size-7 items-center justify-center rounded-md text-muted hover:bg-subtle hover:text-fg"><ChevronsDownUp size={14} /></button>
              <button type="button" title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} aria-label="Toggle theme" onClick={toggleTheme} className="inline-flex size-7 items-center justify-center rounded-md text-muted hover:bg-subtle hover:text-fg">{theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}</button>
            </div>
            <Button size="sm" icon="Wand2" disabled={!canEdit} onClick={arrange} title="Lay modules out left to right following the lines">{multi ? 'Arrange selected' : 'Auto-layout'}</Button>
            <Button size="sm" variant="primary" icon="Plus" disabled={!canEdit} onClick={() => setDialog({ source: focusModuleId })}>New automation</Button>
          </div>
        )}
      </div>

      {tab === 'runs' ? <RunLog /> : (
        <>
          {!canEdit && <Notice tone="info">Your role can view data flows but not change them. Ask a workspace admin for the “Manage workflows” permission.</Notice>}
          {store.mode === 'local' && store.message && <Notice tone="warning"><strong>Field mappings are saved in this browser only.</strong> The workspace database could not be used ({store.message}), so mappings drawn here are not stored on the server and do not run.</Notice>}
          <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_380px]">
            <DataFlowCanvas
              ref={canvas}
              graph={graph}
              positions={positions}
              expanded={expanded}
              selection={selection}
              selectedNodes={selectedNodes}
              focus={focus}
              matchIds={matchIds}
              canEdit={canEdit}
              height={panelHeight}
              checkConnection={check}
              onToggleExpand={toggleExpand}
              onSelect={select}
              onSelectNodes={setSelectedNodes}
              onConnectFields={connectFields}
              onInvalidConnection={(c) => toast.error('These fields can’t be connected', c.errors.join(' '))}
              onMoveNodes={setNodePositions}
              onOpenModule={(id) => go(`/m/${id}`)}
              onDeleteSelection={() => { if (selMapping && canEdit) void removeMapping(selMapping) }}
            />

            <aside className="scroll-thin max-h-[75vh] min-h-60 overflow-y-auto rounded-xl border border-line bg-subtle/30 px-3 pt-3 lg:h-[var(--panel-h)] lg:max-h-none" style={{ ['--panel-h' as string]: panelHeight }} aria-label="Data flow inspector">
              <div className="pb-3">
                {selMapping ? (
                  <MappingInspector
                    key={`${selMapping.id}:${selMapping.version}`}
                    mapping={selMapping}
                    modules={modules}
                    records={records}
                    problems={graph.problems.get(selMapping.id) ?? []}
                    warnings={checkConnection(selMapping.source, selMapping.target, { ...ctx, ignoreId: selMapping.id }).warnings}
                    runs={mappingRuns}
                    canEdit={canEdit}
                    onSave={(cfg, activate) => {
                      const problems = graph.problems.get(selMapping.id) ?? []
                      if (activate && problems.length) { toast.error('Fix the problems before activating', problems[0]); return }
                      if (!adapter.save(selMapping.id, cfg, { activate })) return
                      toast.success(activate ? 'Mapping saved and active' : 'Mapping saved', activate ? undefined : 'It stays switched off until you activate it.')
                    }}
                    onToggle={(v) => adapter.setEnabled(selMapping.id, v)}
                    onDelete={() => removeMapping(selMapping)}
                    onRestore={(v) => { if (adapter.restore(selMapping.id, v)) toast.success(`Version ${v} restored`, store.mode === 'remote' ? 'Stored as a new version, switched off until you activate it.' : undefined) }}
                    onPreviewRun={(p) => adapter.log({ mappingId: selMapping.id, workspaceId: ws, kind: 'preview', status: 'success', message: `Preview: ${p.writes} of ${p.total} records would write, ${p.skipped} skipped` })}
                    onServerTest={store.mode === 'remote' && adapter.dryRun ? serverTest(selMapping) : undefined}
                    onClose={() => setSelection(null)}
                  />
                ) : selFlow ? (
                  <FlowEditor
                    key={selFlow.id}
                    link={selFlow}
                    isNew={draft?.id === selFlow.id}
                    canEdit={canEdit}
                    onSave={(l) => { const saved = saveFlow(l); setDraft(null); setSelection({ kind: 'flow', id: saved.id }); toast.success('Flow saved', saved.enabled ? 'It runs whenever the trigger happens while Zedue is open.' : 'It is switched off for now.') }}
                    onCancel={() => { setDraft(null); setSelection(null) }}
                    onDelete={draft?.id === selFlow.id ? undefined : () => removeFlow(selFlow)}
                    onDuplicate={draft?.id === selFlow.id ? undefined : () => { const c = duplicateFlow(selFlow.id); if (c) { setSelection({ kind: 'flow', id: c.id }); toast.success('Flow duplicated', 'The copy is switched off until you enable it.') } }}
                    onRunNow={draft?.id === selFlow.id ? undefined : () => runNow(selFlow)}
                  />
                ) : selRel ? (
                  <div className="space-y-3">
                    <div className="flex items-center gap-2"><Icon name="Link2" size={16} /><h3 className="text-sm font-semibold">Relationship field</h3></div>
                    <p className="text-[13px]"><strong>{modName(selRel.fromId)}</strong> → <strong>{modName(selRel.toId)}</strong> via “{selRel.label}”.</p>
                    <p className="text-xs text-muted">This line is drawn from an existing relationship field, so it updates automatically. Add or remove the field in the module’s field settings.</p>
                    <div className="flex flex-wrap gap-2"><Button size="sm" icon="ExternalLink" onClick={() => go(`/m/${selRel.fromId}`)}>Open {modName(selRel.fromId)}</Button><Button size="sm" disabled={!canEdit} icon="Plus" onClick={() => startFlow(selRel.fromId, selRel.toId)}>New automation along it</Button></div>
                  </div>
                ) : selCalc ? (
                  <CalcPanel label={selCalc.label} from={`${modName(selCalc.from.split('.')[0])}.${fieldName({ moduleId: selCalc.from.split('.')[0], fieldId: selCalc.from.split('.')[1] })}`} to={`${modName(selCalc.to.split('.')[0])}.${fieldName({ moduleId: selCalc.to.split('.')[0], fieldId: selCalc.to.split('.')[1] })}`} />
                ) : multi ? (
                  <div className="space-y-3">
                    <h3 className="text-sm font-semibold">{selectedNodes.size} modules selected</h3>
                    <ul className="space-y-1 text-[13px]">{[...selectedNodes].map((id) => <li key={id} className="truncate rounded-lg border border-line bg-surface px-2.5 py-1.5">{modName(id)}</li>)}</ul>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => setAllExpanded(true)}>Expand</Button>
                      <Button size="sm" onClick={() => setAllExpanded(false)}>Collapse</Button>
                      <Button size="sm" icon="Wand2" disabled={!canEdit} onClick={arrange}>Arrange</Button>
                      <Button size="sm" variant="ghost" onClick={() => setSelectedNodes(new Set())}>Clear selection</Button>
                    </div>
                    <p className="text-xs text-muted">Drag any selected module to move them together. Shift-click adds or removes a module; Shift-drag on the background selects an area.</p>
                  </div>
                ) : selNode ? (
                  <NodePanel moduleName={selNode.name} icon={selNode.icon} records={recordCounts[selNode.id] ?? 0} status={graph.nodes.find((n) => n.id === selNode.id)?.status ?? 'idle'}
                    incoming={flows.filter((f) => f.targetModuleId === selNode.id)} outgoing={flows.filter((f) => f.sourceModuleId === selNode.id)}
                    mappingsIn={allMappings.filter((m) => m.target.moduleId === selNode.id)} mappingsOut={allMappings.filter((m) => m.source.moduleId === selNode.id)}
                    modName={modName} fieldName={fieldName} canEdit={canEdit} onPick={(id) => setSelection({ kind: 'flow', id })} onPickMapping={(id) => setSelection({ kind: 'mapping', id })}
                    onOpen={() => go(`/m/${selNode.id}`)} onNew={() => setDialog({ source: selNode.id })} />
                ) : (
                  <Overview flows={flows.filter((f) => visibleIds.has(f.sourceModuleId) && visibleIds.has(f.targetModuleId))} mappings={mappings} modules={modules} canEdit={canEdit} problems={graph.problems}
                    fieldName={fieldName} modName={modName} onPick={(id) => setSelection({ kind: 'flow', id })} onPickMapping={(id) => setSelection({ kind: 'mapping', id })} onNew={() => setDialog({ source: focusModuleId })} />
                )}
              </div>
            </aside>
          </div>
          <p className="text-xs text-muted">Click a module to show its fields. Drag from a field’s right handle onto a field of another module to map it (hovering a collapsed module opens it), or click the handle and then the target field. Shift-click or Shift-drag selects several modules; Ctrl/⌘ + scroll zooms. Chained automations stop after {MAX_FLOW_DEPTH} steps.</p>
        </>
      )}

      <NewFlowDialog open={!!dialog} source={dialog?.source} onClose={() => setDialog(null)} onCreate={startFlow} />
    </div>
  )
}

function CalcPanel({ label, from, to }: { label: string; from: string; to: string }) {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2"><Sigma size={16} className="text-[#f9ab00]" /><h3 className="text-sm font-semibold">Calculation dependency</h3></div>
      <p className="flex flex-wrap items-center gap-1 text-[13px]"><strong>{from}</strong><ArrowRight size={13} className="text-muted" /><strong>{to}</strong></p>
      <p className="text-xs text-muted">{label.replace(/^ƒ /, '')} reads the first field to compute the second. Change it in the module’s field settings or with Genius; mappings that would loop through it are refused.</p>
    </div>
  )
}

function MappingList({ items, modName, fieldName, problems, onPick }: { items: FieldMapping[]; modName: (id: ID) => string; fieldName: (r: FieldRef) => string; problems?: Map<string, string[]>; onPick: (id: string) => void }) {
  if (!items.length) return <p className="text-xs text-muted">None</p>
  return (
    <ul className="space-y-1">{items.map((m) => {
      const st = problems?.has(m.id) ? STATUS_TONE.error : STATUS_TONE[m.status]
      return (
        <li key={m.id}>
          <button type="button" onClick={() => onPick(m.id)} className="flex w-full items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-left text-[12px] hover:bg-subtle">
            <span className="size-2 shrink-0 rounded-full" style={{ background: st.color }} title={st.label} />
            <span className="min-w-0 flex-1 truncate">{modName(m.source.moduleId)}.{fieldName(m.source)} → {modName(m.target.moduleId)}.{fieldName(m.target)}</span>
            <span className="shrink-0 text-[11px] text-muted">{st.label}</span>
          </button>
        </li>
      )
    })}</ul>
  )
}

function Overview({ flows, mappings, modules, canEdit, problems, modName, fieldName, onPick, onPickMapping, onNew }: { flows: DataFlowLink[]; mappings: FieldMapping[]; modules: ReturnType<typeof useModules>; canEdit: boolean; problems: Map<string, string[]>; modName: (id: ID) => string; fieldName: (r: FieldRef) => string; onPick: (id: string) => void; onPickMapping: (id: string) => void; onNew: () => void }) {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Field mappings{mappings.length ? ` (${mappings.length})` : ''}</h3>
        {mappings.length === 0 ? <p className="text-[13px] text-muted">Click a module to show its fields, then drag from a field’s right handle onto a field of another module. Each mapping gets its own conditions, value mapping, transformation and conflict policy.</p> : <MappingList items={mappings} modName={modName} fieldName={fieldName} problems={problems} onPick={onPickMapping} />}
      </div>
      <div className="space-y-2">
        <div className="flex items-center gap-2"><h3 className="flex-1 text-sm font-semibold">Automations{flows.length ? ` (${flows.length})` : ''}</h3><Button size="sm" icon="Plus" disabled={!canEdit} onClick={onNew}>New</Button></div>
        {flows.length === 0 ? (
          <p className="text-[13px] text-muted">An automation says: <em>when</em> something happens to a record, <em>if</em> it matches, <em>then</em> create, update or link records in another module.</p>
        ) : (
          <ul className="space-y-2">
            {flows.map((f) => (
              <li key={f.id} className="rounded-xl border border-line bg-surface p-2.5">
                <div className="flex items-start gap-2">
                  <span className="mt-1 size-2.5 shrink-0 rounded-full" style={{ background: actionMeta(f.action.type).color }} aria-hidden />
                  <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onPick(f.id)}>
                    <span className="block truncate text-[13px] font-semibold hover:underline">{f.name}</span>
                    <span className="mt-0.5 block text-xs text-muted">{flowSummary(f, modules)}</span>
                  </button>
                  <Switch checked={f.enabled} disabled={!canEdit} label={`${f.enabled ? 'Disable' : 'Enable'} ${f.name}`} onChange={(v) => setFlowEnabled(f.id, v)} />
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1 text-[11px] text-muted">{FLOW_ACTIONS.map((a) => <span key={a.id} className="inline-flex items-center gap-1"><span className="size-2 rounded-full" style={{ background: a.color }} />{a.label}</span>)}</div>
      </div>
    </div>
  )
}

function NodePanel({ moduleName, icon, records, status, incoming, outgoing, mappingsIn, mappingsOut, modName, fieldName, canEdit, onPick, onPickMapping, onOpen, onNew }: { moduleName: string; icon: string; records: number; status: keyof typeof STATUS_META; incoming: DataFlowLink[]; outgoing: DataFlowLink[]; mappingsIn: FieldMapping[]; mappingsOut: FieldMapping[]; modName: (id: ID) => string; fieldName: (r: FieldRef) => string; canEdit: boolean; onPick: (id: string) => void; onPickMapping: (id: string) => void; onOpen: () => void; onNew: () => void }) {
  const List = ({ title, items, other }: { title: string; items: DataFlowLink[]; other: (f: DataFlowLink) => ID }) => (
    <div>
      <h4 className="mb-1 text-xs font-semibold text-muted uppercase">{title} ({items.length})</h4>
      {items.length === 0 ? <p className="text-xs text-muted">None</p> : (
        <ul className="space-y-1">{items.map((f) => <li key={f.id}><button type="button" onClick={() => onPick(f.id)} className="flex w-full items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-left text-[13px] hover:bg-subtle"><span className="size-2 rounded-full" style={{ background: actionMeta(f.action.type).color }} /><span className="min-w-0 flex-1 truncate">{f.name}</span><span className="text-xs text-muted">{modName(other(f))}</span></button></li>)}</ul>
      )}
    </div>
  )
  const st = STATUS_META[status]
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <span className="flex size-10 items-center justify-center rounded-lg border border-line bg-subtle text-muted"><Icon name={icon} size={18} /></span>
        <div className="min-w-0 flex-1"><h3 className="truncate text-sm font-semibold">{moduleName}</h3><p className="text-xs text-muted">{records} active record{records === 1 ? '' : 's'}</p></div>
        <Badge color={st.color}>{st.label}</Badge>
      </div>
      <div className="flex flex-wrap gap-2"><Button size="sm" icon="ExternalLink" onClick={onOpen}>Open records</Button><Button size="sm" variant="primary" icon="Plus" disabled={!canEdit} onClick={onNew}>New automation</Button></div>
      <div><h4 className="mb-1 text-xs font-semibold text-muted uppercase">Mapped into ({mappingsIn.length})</h4><MappingList items={mappingsIn} modName={modName} fieldName={fieldName} onPick={onPickMapping} /></div>
      <div><h4 className="mb-1 text-xs font-semibold text-muted uppercase">Mapped out ({mappingsOut.length})</h4><MappingList items={mappingsOut} modName={modName} fieldName={fieldName} onPick={onPickMapping} /></div>
      <List title="Automations out" items={outgoing} other={(f) => f.targetModuleId} />
      <List title="Automations in" items={incoming} other={(f) => f.sourceModuleId} />
    </div>
  )
}
