import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { format } from 'date-fns'
import { ChevronDown, Download, Filter as FilterIcon, ListFilter, Settings2, X, ArrowUpDown, Columns3, Layers } from 'lucide-react'
import type { Field, ID, Module, View, ViewConfig, ViewType } from '#/types'
import { useCtx, usePerms, useRecords, useUsers, useViews } from '#/hooks/useData'
import { useViewStore } from '#/stores/collections'
import { useRecordStore } from '#/stores/recordStore'
import { useUiStore } from '#/stores/uiStore'
import { applyFilters, applySorts, searchRecords } from '#/utils/records'
import { recordsToTable, toCsv, tableToXlsxBlob } from '#/utils/csv'
import { downloadBlob, downloadText, safeFileName } from '#/utils/download'
import { toast } from '#/utils/toast'
import { bulkEditRecords, guardExport, purgeRecords, restoreRecords, softDeleteRecords } from '#/lib/protection'
import { cn, uid } from '#/utils/id'
import { emptyViewConfig, newView } from '#/services/defaults'
import { Button } from '#/components/ui/Button'
import { Menu, Popover } from '#/components/ui/Popover'
import { Modal } from '#/components/ui/Modal'
import { Checkbox, Field as FormField, Select, SearchInput } from '#/components/ui/controls'
import { Avatar, EmptyState } from '#/components/ui/misc'
import { Icon } from '#/components/ui/Icon'
import { FieldInput } from '#/components/fields/FieldInput'
import { FilterEditor, SortEditor } from './FilterEditor'
import { TableView } from './TableView'
import { KanbanView } from './KanbanView'
import { LanesView } from './LanesView'
import { WorkloadView } from './WorkloadView'
import { MindMapView } from './MindMapView'
import { MapView } from './MapView'
import { DashboardView } from './DashboardView'
import { ActivityView } from './ActivityView'
import { TeamView } from './TeamView'
import { HAS_SETTINGS, HIDE_FIELDS, HIDE_GROUP, HIDE_SORT, ViewSettings } from './ViewSettings'
import { readModuleView, writeModuleView } from '#/services/viewPrefs'
import { CalendarView } from './CalendarView'
import { TimelineView } from './TimelineView'
import { CardView, GalleryView, ListView } from './SimpleViews'
import { ImportWizard } from './ImportWizard'
import type { ViewProps } from './viewTypes'
import { relevantViewTypes } from '#/lib/views/moduleViews'

export const VIEW_TYPES: { id: ViewType; label: string; icon: string; hint: string }[] = [
  { id: 'list', label: 'List', icon: 'LayoutList', hint: 'Compact list' },
  { id: 'kanban', label: 'Board', icon: 'KanbanSquare', hint: 'Drag cards between columns' },
  { id: 'calendar', label: 'Calendar', icon: 'CalendarDays', hint: 'By a date field' },
  // `timeline` is the Gantt chart (the id predates the label, so saved views keep working); `lanes` is the Timeline
  { id: 'timeline', label: 'Gantt', icon: 'GanttChart', hint: 'Start → end bars' },
  { id: 'table', label: 'Table', icon: 'Table2', hint: 'Rows & resizable columns' },
  { id: 'lanes', label: 'Timeline', icon: 'Rows3', hint: 'Date ranges on lanes by status or assignee' },
  { id: 'workload', label: 'Workload', icon: 'BarChart3', hint: 'Capacity per person by day / week' },
  { id: 'mindmap', label: 'Mind Map', icon: 'Network', hint: 'Module → groups → records' },
  { id: 'map', label: 'Map', icon: 'MapPin', hint: 'Records with a location' },
  { id: 'gallery', label: 'Gallery', icon: 'GalleryHorizontal', hint: 'Image cards' },
  { id: 'card', label: 'Cards', icon: 'Grid2x2', hint: 'Detail cards' },
  { id: 'dashboard', label: 'Dashboard', icon: 'LayoutDashboard', hint: 'Counts and charts' },
  { id: 'activity', label: 'Activity', icon: 'Activity', hint: 'Created, edited and deleted' },
  { id: 'team', label: 'Team', icon: 'Users', hint: 'People and their open items' },
]

export function orderedFields(module: Module, config: ViewConfig, canSee: (f: Field) => boolean): Field[] {
  const byId = new Map(module.fields.map((f) => [f.id, f]))
  const ordered = [...config.fieldOrder.map((id) => byId.get(id)).filter((f): f is Field => !!f), ...module.fields.filter((f) => !config.fieldOrder.includes(f.id))]
  return ordered.filter((f) => !config.hiddenFieldIds.includes(f.id) && canSee(f) && f.type !== 'password')
}

type Scope = 'active' | 'archived' | 'trash'

const SETTING_KEYS: (keyof ViewConfig)[] = ['dateFieldId', 'endDateFieldId', 'imageFieldId', 'assigneeFieldId', 'estimateFieldId', 'workloadBucket', 'capacity', 'geoFieldId', 'lngFieldId']

export function RecordsView({ module, defaultViewId, hideHeader }: { module: Module; defaultViewId?: ID; hideHeader?: boolean }) {
  const perms = usePerms()
  const ctx = useCtx()
  const views = useViews(module.id)
  const [viewId, setViewIdState] = useState<ID | null>(() => defaultViewId ?? readModuleView(module.id))
  const setViewId = (id: ID) => { setViewIdState(id); writeModuleView(module.id, id) }
  const [draft, setDraft] = useState<ViewConfig | null>(null)
  const [search, setSearch] = useState('')
  const [scope, setScope] = useState<Scope>('active')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [importOpen, setImportOpen] = useState(false)
  const [bulkOpen, setBulkOpen] = useState(false)
  const showRecord = useUiStore((s) => s.showRecord)
  const startNew = useUiStore((s) => s.startNewRecord)
  const all = useRecords(module.id)
  // another module remembers its own view
  const lastModule = useRef(module.id)
  useEffect(() => { if (lastModule.current !== module.id) { lastModule.current = module.id; setViewIdState(defaultViewId ?? readModuleView(module.id)) } }, [module.id, defaultViewId])
  const trashed = useRecords(module.id, { deleted: true })

  const active: View | undefined = views.find((v) => v.id === viewId) ?? views[0]
  const virtual = !active
  const baseConfig = active?.config ?? emptyViewConfig()
  const config = draft ?? baseConfig
  const viewType: ViewType = active?.type ?? 'table'
  const dirty = draft !== null

  useEffect(() => {
    setDraft(null)
    setSelected(new Set())
  }, [active?.id, module.id])
  useEffect(() => setSelected(new Set()), [scope, search])

  const canSee = useCallback((f: Field) => perms.fieldAccess(f) !== 'hidden', [perms])
  const fields = useMemo(() => orderedFields(module, config, canSee), [module, config, canSee])

  const pool = scope === 'trash' ? trashed : scope === 'archived' ? all.filter((r) => r.archived) : all.filter((r) => !r.archived)
  const records = useMemo(() => {
    let r = searchRecords(module, pool, search, ctx)
    r = applyFilters(module, r, config.filters, ctx)
    return applySorts(module, r, config.sorts, ctx)
  }, [module, pool, search, config.filters, config.sorts, ctx])

  const patchConfig = useCallback((p: Partial<ViewConfig>) => setDraft((d) => ({ ...(d ?? baseConfig), ...p })), [baseConfig])

  const canEdit = perms.canModule(module, 'edit')
  const canCreate = perms.canModule(module, 'create')
  const canDelete = perms.canModule(module, 'delete')
  const canExport = perms.can('exportData')
  const rs = useRecordStore.getState()
  const onUpdateRecord = (id: string, patch: Record<string, unknown>) => {
    const res = rs.update(id, patch, { validate: true })
    if (res?.errors) toast.error('Could not update', Object.values(res.errors)[0])
  }

  const users = useUsers()
  const addView = (type: ViewType, label: string) => {
    const taken = views.filter((v) => v.type === type).length
    const created = newView(module.workspaceId, module, taken ? `${label} ${taken + 1}` : label, type, undefined, views.length)
    useViewStore.getState().add(created)
    setViewId(created.id)
  }
  const userFields = module.fields.filter((f) => f.type === 'user' && canSee(f))
  const assigneeField = userFields.find((f) => /assign|owner/i.test(f.label + f.name)) ?? userFields[0]
  const assigneeFilter = assigneeField ? config.filters.find((f) => f.fieldId === assigneeField.id && f.op === 'equals') : undefined
  const setAssignee = (userId: string | null) => {
    if (!assigneeField) return
    const rest = config.filters.filter((f) => f !== assigneeFilter)
    patchConfig({ filters: userId ? [...rest, { id: assigneeFilter?.id ?? uid('flt'), fieldId: assigneeField.id, op: 'equals', value: userId }] : rest })
  }
  const taskLike = /task/i.test(module.name)
  const addLabel = taskLike ? 'Add Task' : `Add ${module.singularName || 'record'}`

  // what a view is set up with (its date / person / location field ...) is saved on the view straight away; filters, sorts,
  // grouping and column tweaks stay a draft until "Save view", as before
  const applyConfig = (p: Partial<ViewConfig>) => {
    const settings: Partial<ViewConfig> = {}
    const rest: Partial<ViewConfig> = {}
    for (const [k, v] of Object.entries(p)) ((SETTING_KEYS as string[]).includes(k) ? settings : rest)[k as keyof ViewConfig] = v as never
    if (active && canEdit && Object.keys(settings).length) {
      useViewStore.getState().update(active.id, { config: { ...active.config, ...settings } })
      if (draft) setDraft({ ...draft, ...settings })
      if (Object.keys(rest).length) patchConfig(rest)
    } else patchConfig(p)
  }
  const saveView = () => {
    if (!active || !draft) return
    useViewStore.getState().update(active.id, { config: draft })
    setDraft(null)
    toast.success('View saved')
  }
  // one record to the trash is routine: no question, an Undo toast instead
  const deleteRecord = (id: string) => softDeleteRecords([id])

  const viewProps: ViewProps = {
    module, records, config, ctx, fields, selected, onSelect: setSelected, onOpen: (id) => showRecord(module.id, id), onConfig: applyConfig, canEdit, canCreate,
    onUpdateRecord, onAdd: (initial) => startNew(module.id, initial), onDelete: canDelete ? (id) => void deleteRecord(id) : undefined, search,
  }

  const exportRows = (kind: 'csv' | 'xlsx', which: 'view' | 'all') => {
    const recs = which === 'view' ? records : all
    return guardExport(recs.length, async () => {
      const rows = recordsToTable(module, recs, ctx, which === 'view' ? fields : module.fields.filter(canSee))
      const base = `${safeFileName(module.name)}-${format(new Date(), 'yyyyMMdd')}`
      if (kind === 'csv') downloadText(toCsv(rows), `${base}.csv`, 'text/csv')
      else downloadBlob(await tableToXlsxBlob([{ name: module.name, rows }]), `${base}.xlsx`)
      toast.success(`Exported ${recs.length} record${recs.length === 1 ? '' : 's'}`)
    }, { module })
  }

  const selIds = [...selected]
  const bulkDelete = async () => {
    const r = await softDeleteRecords(selIds)
    if (r.ok) setSelected(new Set())
  }
  const bulkPurge = async () => {
    const r = await purgeRecords(selIds)
    if (r.ok) setSelected(new Set())
  }

  const groupable = module.fields.filter((f) => !['password', 'file', 'image', 'document', 'signature', 'longText', 'address'].includes(f.type))
  const kanbanGroupable = module.fields.filter((f) => f.type === 'dropdown' || f.type === 'radio')
  const laneGroupable = module.fields.filter((f) => f.type === 'dropdown' || f.type === 'radio' || f.type === 'user')
  const activeFilters = config.filters.filter((f) => f.fieldId).length

  const View = { table: TableView, kanban: KanbanView, list: ListView, calendar: CalendarView, timeline: TimelineView, gallery: GalleryView, card: CardView, lanes: LanesView, workload: WorkloadView, mindmap: MindMapView, map: MapView, dashboard: DashboardView, activity: ActivityView, team: TeamView }[viewType]

  return (
    <div className="space-y-3" data-geni-kind="module" data-geni-module={module.id} data-geni-label={`Module: ${module.name}`}>
      {/* view tabs */}
      <div className="scroll-thin flex items-center gap-1 overflow-x-auto border-b border-line">
        {views.map((v) => {
          const t = VIEW_TYPES.find((x) => x.id === v.type)
          const on = v.id === active?.id
          return (
            <div key={v.id} className={cn('-mb-px flex shrink-0 items-center rounded-t-lg border-b-2', on ? 'border-primary' : 'border-transparent')} data-geni-kind="widget" data-geni-atomic="" data-geni-widget={v.id} data-geni-label={`View: ${v.name}`}>
              <button type="button" onClick={() => setViewId(v.id)} className={cn('flex items-center gap-1.5 px-2.5 py-2 text-[13px] font-medium', on ? 'text-link' : 'text-muted hover:text-fg')}>
                <Icon name={t?.icon} size={14} /> {v.name}
              </button>
            </div>
          )
        })}
        {virtual && <span className="px-2 text-xs text-muted">Default view</span>}
        {canCreate && (
          <Menu
            width={230}
            items={relevantViewTypes(module).map((id) => VIEW_TYPES.find((t) => t.id === id)!).map((t) => ({ label: `${t.label} view`, icon: t.icon, hint: t.hint, onClick: () => addView(t.id, t.label) }))}
            trigger={({ toggle, ref }) => (
              <button ref={ref} type="button" onClick={toggle} className="-mb-px flex shrink-0 items-center gap-1 rounded-t-lg px-2.5 py-2 text-[13px] font-medium text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-primary">
                <Icon name="Plus" size={14} /> View
              </button>
            )}
          />
        )}
      </div>

      {/* toolbar */}
      {!hideHeader && (
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput value={search} onChange={setSearch} placeholder={`Search ${module.name.toLowerCase()}…`} className="w-full sm:w-60" />
          <Popover
            trigger={({ toggle, ref }) => <Button ref={ref} size="sm" variant={activeFilters ? 'soft' : 'secondary'} onClick={toggle}><FilterIcon size={14} /> Filter{activeFilters ? ` · ${activeFilters}` : ''}</Button>}
          >
            {() => <FilterEditor module={module} filters={config.filters} onChange={(filters) => patchConfig({ filters })} />}
          </Popover>
          {!HIDE_SORT.includes(viewType) && (
            <Popover trigger={({ toggle, ref }) => <Button ref={ref} size="sm" variant={config.sorts.length ? 'soft' : 'secondary'} onClick={toggle}><ArrowUpDown size={14} /> Sort{config.sorts.length ? ` · ${config.sorts.length}` : ''}</Button>}>
              {() => <SortEditor module={module} sorts={config.sorts} onChange={(sorts) => patchConfig({ sorts })} />}
            </Popover>
          )}
          {!HIDE_GROUP.includes(viewType) && (
            <Popover width={240} trigger={({ toggle, ref }) => <Button ref={ref} size="sm" variant={config.groupBy ? 'soft' : 'secondary'} onClick={toggle}><Layers size={14} /> Group{config.groupBy ? `: ${module.fields.find((f) => f.id === config.groupBy)?.label ?? ''}` : ''}</Button>}>
              {(close) => (
                <div>
                  <button type="button" onClick={() => { patchConfig({ groupBy: undefined }); close() }} className="w-full rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-subtle">No grouping</button>
                  {(viewType === 'kanban' ? kanbanGroupable : viewType === 'lanes' ? laneGroupable : groupable).map((f) => (
                    <button key={f.id} type="button" onClick={() => { patchConfig({ groupBy: f.id }); close() }} className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-subtle', config.groupBy === f.id && 'text-link')}>
                      {f.label} {config.groupBy === f.id && <Icon name="Check" size={13} className="ml-auto" />}
                    </button>
                  ))}
                  {viewType === 'kanban' && kanbanGroupable.length === 0 && <p className="px-2.5 py-2 text-xs text-muted">Add a Dropdown field to group a board.</p>}
                </div>
              )}
            </Popover>
          )}
          {!HIDE_FIELDS.includes(viewType) && (
            <Popover width={240} trigger={({ toggle, ref }) => <Button ref={ref} size="sm" variant={config.hiddenFieldIds.length ? 'soft' : 'secondary'} onClick={toggle}><Columns3 size={14} /> Customize{config.hiddenFieldIds.length ? ` · ${module.fields.length - config.hiddenFieldIds.length}/${module.fields.length}` : ''}</Button>}>
              {() => (
                <div className="space-y-0.5 p-1">
                  {module.fields.filter((f) => f.type !== 'password' && canSee(f)).map((f) => (
                    <div key={f.id} className="rounded-lg px-1.5 py-1 hover:bg-subtle">
                      <Checkbox checked={!config.hiddenFieldIds.includes(f.id)} onChange={(v) => patchConfig({ hiddenFieldIds: v ? config.hiddenFieldIds.filter((x) => x !== f.id) : [...config.hiddenFieldIds, f.id] })} label={f.label} />
                    </div>
                  ))}
                  <div className="flex justify-between pt-1"><Button size="xs" variant="ghost" onClick={() => patchConfig({ hiddenFieldIds: [] })}>Show all</Button><Button size="xs" variant="ghost" onClick={() => patchConfig({ hiddenFieldIds: module.fields.slice(1).map((f) => f.id) })}>Hide all</Button></div>
                </div>
              )}
            </Popover>
          )}
          {HAS_SETTINGS.includes(viewType) && (
            <Popover width={280} trigger={({ toggle, ref }) => <Button ref={ref} size="sm" onClick={toggle}><Settings2 size={14} /> View settings</Button>}>
              {() => <ViewSettings module={module} type={viewType} config={config} onChange={applyConfig} />}
            </Popover>
          )}
          {assigneeField && (
            <Popover width={230} trigger={({ toggle, ref }) => <Button ref={ref} size="sm" variant={assigneeFilter ? 'soft' : 'secondary'} onClick={toggle}><Icon name="User" size={14} /> {assigneeFilter ? (users.find((u) => u.id === assigneeFilter.value)?.name ?? 'Assignee') : 'Assignee'}</Button>}>
              {(close) => (
                <div className="p-1">
                  <button type="button" onClick={() => { setAssignee(null); close() }} className="w-full rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-subtle">Anyone</button>
                  {users.map((u) => (
                    <button key={u.id} type="button" onClick={() => { setAssignee(u.id); close() }} className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-subtle', assigneeFilter?.value === u.id && 'text-link')}>
                      <Avatar name={u.name} size={20} /> <span className="truncate">{u.name}</span>
                      {assigneeFilter?.value === u.id && <Icon name="Check" size={13} className="ml-auto" />}
                    </button>
                  ))}
                  {users.length === 0 && <p className="px-2.5 py-2 text-xs text-muted">No people yet. Invite your team first.</p>}
                </div>
              )}
            </Popover>
          )}
          {dirty && !virtual && canEdit && <Button size="sm" variant="soft" icon="Save" onClick={saveView}>Save view</Button>}
          {dirty && <Button size="sm" variant="ghost" onClick={() => setDraft(null)}><X size={13} /> Reset</Button>}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Menu
              width={200}
              items={[
                { label: 'Active only', icon: 'CircleDot', checked: scope === 'active', onClick: () => setScope('active') },
                { label: 'Closed (archived)', icon: 'Archive', checked: scope === 'archived', onClick: () => setScope('archived') },
                { label: `Trash${trashed.length ? ` (${trashed.length})` : ''}`, icon: 'Trash2', checked: scope === 'trash', onClick: () => setScope('trash') },
              ]}
              trigger={({ toggle, ref }) => <Button ref={ref} size="sm" variant={scope !== 'active' ? 'soft' : 'secondary'} onClick={toggle}><Icon name="CircleCheck" size={14} /> {scope === 'trash' ? 'Trash' : 'Closed'}{scope === 'archived' ? ' · shown' : ''}</Button>}
            />
            {canCreate && <Button size="sm" icon="Upload" onClick={() => setImportOpen(true)}>Import</Button>}
            {canExport && (
              <Menu
                items={[
                  { label: 'CSV — current view', icon: 'Download', onClick: () => void exportRows('csv', 'view') },
                  { label: 'Excel — current view', icon: 'Download', onClick: () => void exportRows('xlsx', 'view') },
                  { divider: true },
                  { label: 'CSV — all records', icon: 'Download', onClick: () => void exportRows('csv', 'all') },
                  { label: 'Excel — all records', icon: 'Download', onClick: () => void exportRows('xlsx', 'all') },
                ]}
                width={230}
                trigger={({ toggle, ref }) => <Button ref={ref} size="sm" onClick={toggle}><Download size={14} /> Export</Button>}
              />
            )}
            {canCreate && (
              <div className="inline-flex items-stretch">
                <Button size="sm" variant="primary" icon="Plus" className="rounded-r-none" onClick={() => startNew(module.id)}>{addLabel}</Button>
                <Menu
                  width={200}
                  align="right"
                  items={[
                    { label: addLabel.replace('Add ', 'New '), icon: 'Plus', onClick: () => startNew(module.id) },
                    { label: 'Import from file', icon: 'Upload', onClick: () => setImportOpen(true) },
                  ]}
                  trigger={({ toggle, ref }) => <Button ref={ref} size="sm" variant="primary" aria-label="More ways to add" className="rounded-l-none border-l border-white/25 px-1.5" onClick={toggle}><ChevronDown size={14} /></Button>}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line-strong bg-subtle px-3 py-2 text-[13px]">
          <strong>{selected.size} selected</strong>
          {scope === 'trash' ? (
            <>
              <Button size="xs" icon="RotateCcw" onClick={() => { restoreRecords(selIds); setSelected(new Set()) }}>Restore</Button>
              <Button size="xs" variant="danger" disabled={!canDelete} onClick={() => void bulkPurge()}>Delete forever</Button>
            </>
          ) : (
            <>
              <Button size="xs" disabled={!canEdit} onClick={() => setBulkOpen(true)}><ListFilter size={12} /> Bulk edit</Button>
              <Button size="xs" disabled={!canEdit} onClick={() => { rs.archive(selIds, scope !== 'archived'); setSelected(new Set()); toast.success(scope === 'archived' ? 'Unarchived' : 'Archived') }}>{scope === 'archived' ? 'Unarchive' : 'Archive'}</Button>
              <Button size="xs" variant="danger" disabled={!canDelete} onClick={() => void bulkDelete()}>Delete</Button>
            </>
          )}
          <button type="button" className="ml-auto text-xs text-muted hover:text-fg" onClick={() => setSelected(new Set())}>Clear selection</button>
        </div>
      )}

      {records.length === 0 && viewType !== 'activity' && viewType !== 'team' ? (
        scope === 'trash' ? <EmptyState icon="Trash2" title="Trash is empty" description="Deleted records wait here until you restore or permanently delete them." />
        : scope === 'archived' ? <EmptyState icon="Archive" title="No archived records" description="Archive records you no longer need day-to-day. They stay searchable here." />
        : all.length === 0 ? <EmptyState icon={module.icon} title={`No ${module.name.toLowerCase()} yet`} description="Add your first record, import a spreadsheet, or collect entries with a form." action={canCreate ? <><Button variant="primary" icon="Plus" onClick={() => startNew(module.id)}>Add record</Button><Button icon="Upload" onClick={() => setImportOpen(true)}>Import CSV / Excel</Button></> : undefined} />
        : <EmptyState icon="SearchX" title="No records match" description="Try clearing the search or filters." action={<Button onClick={() => { setSearch(''); patchConfig({ filters: [] }) }}>Clear search & filters</Button>} />
      ) : (
        <View {...viewProps} />
      )}
      <div className="text-xs text-muted">{records.length} record{records.length === 1 ? '' : 's'}{records.length !== pool.length ? ` of ${pool.length}` : ''}</div>

      <ImportWizard module={module} open={importOpen} onClose={() => setImportOpen(false)} />
      <BulkEditModal module={module} open={bulkOpen} ids={selIds} onClose={() => setBulkOpen(false)} onDone={() => setSelected(new Set())} />
    </div>
  )
}

function BulkEditModal({ module, open, ids, onClose, onDone }: { module: Module; open: boolean; ids: string[]; onClose: () => void; onDone: () => void }) {
  const editable = module.fields.filter((f) => !['formula', 'autoId', 'password', 'signature', 'file', 'image', 'document'].includes(f.type) && !f.unique)
  const [fieldId, setFieldId] = useState('')
  const [value, setValue] = useState<unknown>('')
  useEffect(() => { if (open) { setFieldId(editable[0]?.id ?? ''); setValue('') } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const field = editable.find((f) => f.id === fieldId)
  const apply = async () => {
    if (!field) return
    onClose()
    const res = await bulkEditRecords(ids, { [field.id]: value })
    if (!res.ok) return
    if (res.result.failed && !res.result.updated) toast.warning('Nothing updated', 'Every record failed validation for this value.')
    onDone()
  }
  return (
    <Modal open={open} onClose={onClose} title={`Bulk edit ${ids.length} record${ids.length === 1 ? '' : 's'}`} size="sm" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={apply} disabled={!field}>Apply to {ids.length}</Button></>}>
      <div className="space-y-4">
        <FormField label="Field to change"><Select value={fieldId} onChange={(e) => { setFieldId(e.target.value); setValue('') }}>{editable.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</Select></FormField>
        {field && <FormField label="New value" hint="Leave empty to clear the field."><FieldInput field={{ ...field, readOnly: false }} value={value} onChange={setValue} ownerModuleId={module.id} /></FormField>}
      </div>
    </Modal>
  )
}
