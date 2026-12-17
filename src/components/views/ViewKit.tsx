import { useMemo, useState, type ReactNode } from 'react'
import { ArrowUpDown, Bookmark, ChevronDown, Columns3, ListFilter } from 'lucide-react'
import { Button } from '#/components/ui/Button'
import { Menu, Popover, type MenuItem } from '#/components/ui/Popover'
import { Select, SearchInput } from '#/components/ui/controls'
import { Segmented, EmptyState } from '#/components/ui/misc'
import { PrefSyncNotice } from '#/components/prefs/PrefSyncNotice'
import { promptDialog } from '#/utils/toast'
import { undoToast } from '#/lib/protection'
import { cn } from '#/utils/id'
import { LAYOUT_META, applyView, defaultViewState, orderFields, relevantLayouts, type LayoutKind, type ViewState } from '#/lib/views'
import type { ViewAdapter } from './adapter'
import { useSavedViews } from './useSavedViews'
import { FieldsPanel, FilterPanel, SortPanel } from './ViewPanels'
import { QuickPreview } from './QuickPreview'
import { TableLayout } from './layouts/TableLayout'
import { CardLayout, GalleryLayout, ListLayout } from './layouts/SimpleLayouts'
import { KanbanBoard } from './layouts/KanbanBoard'
import type { LayoutProps } from './layouts/layoutProps'

const LAYOUTS: Record<LayoutKind, <T>(p: LayoutProps<T>) => ReactNode> = {
  table: TableLayout,
  list: ListLayout,
  kanban: KanbanBoard,
  card: CardLayout,
  gallery: GalleryLayout,
}

function ToolButton({ icon, label, count, active, ...rest }: { icon: ReactNode; label: string; count?: number; active?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement> & { ref?: React.Ref<HTMLButtonElement> }) {
  return (
    <button type="button" {...rest} className={cn('ui-motion inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-primary', active ? 'border-primary/40 bg-primary-soft text-fg' : 'border-line bg-surface text-muted hover:text-fg')}>
      {icon}<span className="hidden sm:inline">{label}</span>{!!count && <span className="rounded bg-surface px-1 text-[11px] tabular-nums">{count}</span>}
    </button>
  )
}

/**
 * A complete records surface for any adapter: saved views, layout switcher (only the layouts that suit the data),
 * search, filter, sort, group, fields, quick preview, hover details and per-row quick actions.
 */
export function ViewKit<T>({ adapter, toolbarExtra }: { adapter: ViewAdapter<T>; toolbarExtra?: ReactNode }) {
  const fallback = useMemo(() => defaultViewState(adapter.fields, adapter.config), [adapter.fields, adapter.config])
  const sv = useSavedViews(adapter.id, fallback)
  const [search, setSearch] = useState('')
  const [previewId, setPreviewId] = useState<string | null>(null)
  const layouts = relevantLayouts(adapter.fields, adapter.config.layouts)
  const state: ViewState = layouts.includes(sv.state.layout) ? sv.state : { ...sv.state, layout: layouts[0] ?? 'table' }
  const visible = orderFields(adapter.fields, state)
  const rows = useMemo(() => applyView(adapter.rows, adapter.fields, state, search), [adapter.rows, adapter.fields, state, search])
  const groupable = adapter.fields.filter((f) => f.kind === 'choice' || f.kind === 'user' || f.kind === 'boolean' || f.kind === 'multi')
  const boardable = adapter.fields.filter((f) => f.kind === 'choice' || f.kind === 'user')
  const kanban = state.layout === 'kanban'
  const groupId = kanban ? (boardable.some((f) => f.id === state.groupBy) ? state.groupBy : adapter.config.boardField ?? boardable[0]?.id) : state.groupBy
  const groupField = adapter.fields.find((f) => f.id === groupId)
  const previewRow = previewId ? adapter.rows.find((r) => adapter.rowId(r) === previewId) ?? null : null

  const setLayout = (l: LayoutKind) => sv.patch({ layout: l, ...(l === 'kanban' && !boardable.some((f) => f.id === state.groupBy) && (adapter.config.boardField ?? boardable[0]) ? { groupBy: adapter.config.boardField ?? boardable[0]!.id } : {}) })

  const saveAs = async () => {
    const name = await promptDialog({ title: 'Save view', message: 'Saves the layout, fields, filters, sort and grouping you see now.', label: 'View name', placeholder: 'e.g. My open deals', confirmLabel: 'Save view', validate: (v: string) => (v.trim() ? undefined : 'Give the view a name') })
    if (name?.trim()) sv.saveAs(name)
  }
  const rename = async () => {
    if (!sv.active) return
    const name = await promptDialog({ title: 'Rename view', label: 'View name', initial: sv.active.name, confirmLabel: 'Rename' })
    if (name?.trim()) sv.rename(sv.active.id, name)
  }
  const remove = () => {
    if (!sv.active) return
    const gone = sv.active
    sv.remove(gone.id)
    undoToast(`Deleted view “${gone.name}”`, () => sv.restore(gone))
  }
  const viewItems: MenuItem[] = [
    { label: 'Default view', icon: 'LayoutGrid', checked: !sv.active, onClick: () => sv.select(null) },
    ...sv.views.map((v) => ({ label: v.name, icon: LAYOUT_META[v.state.layout].icon, checked: sv.active?.id === v.id, onClick: () => sv.select(v.id) })),
    { divider: true },
    ...(sv.active ? [{ label: 'Save changes', icon: 'Save', disabled: !sv.dirty, onClick: sv.save }] : []),
    { label: 'Save as new view…', icon: 'Plus', onClick: () => void saveAs() },
    ...(sv.active ? [{ label: 'Rename view…', icon: 'Pencil', onClick: () => void rename() }, { label: 'Delete view', icon: 'Trash2', danger: true, onClick: remove }] : []),
    ...(sv.dirty ? [{ label: 'Discard changes', icon: 'RotateCcw', onClick: sv.discard }] : []),
  ]

  const Layout = LAYOUTS[state.layout]
  const layoutProps: LayoutProps<T> = { adapter, rows, fields: visible, state, patch: sv.patch, groupField, preview: (r) => setPreviewId(adapter.rowId(r)) }

  return (
    <div className="space-y-3">
      {adapter.notice}
      <div className="flex flex-wrap items-center gap-2">
        <Menu width={240} label="Saved views" items={viewItems}
          trigger={({ toggle, ref, open }) => (
            <button ref={ref} type="button" onClick={toggle} aria-expanded={open} className="inline-flex h-8 max-w-56 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium hover:bg-subtle focus-visible:outline-2 focus-visible:outline-primary">
              <Bookmark size={14} aria-hidden className="shrink-0 text-muted" />
              <span className="truncate">{sv.active?.name ?? 'Default view'}</span>
              {sv.dirty && <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-label="Unsaved changes" />}
              <ChevronDown size={13} aria-hidden className="shrink-0 text-muted" />
            </button>
          )}
        />
        {layouts.length > 1 && <Segmented options={layouts.map((l) => ({ id: l, label: LAYOUT_META[l].label, icon: LAYOUT_META[l].icon }))} value={state.layout} onChange={setLayout} />}
        <SearchInput value={search} onChange={setSearch} placeholder={`Search ${adapter.noun}s…`} className="min-w-40 flex-1 sm:max-w-64" />
        <Popover label="Filter" width={420} trigger={({ toggle, ref, open }) => <ToolButton ref={ref} onClick={toggle} aria-expanded={open} icon={<ListFilter size={14} aria-hidden />} label="Filter" count={state.filters.length} active={state.filters.length > 0} />}>
          {() => <FilterPanel fields={adapter.fields} filters={state.filters} onChange={(filters) => sv.patch({ filters })} />}
        </Popover>
        <Popover label="Sort" width={320} trigger={({ toggle, ref, open }) => <ToolButton ref={ref} onClick={toggle} aria-expanded={open} icon={<ArrowUpDown size={14} aria-hidden />} label="Sort" count={state.sorts.length} active={state.sorts.length > 0} />}>
          {() => <SortPanel fields={adapter.fields} sorts={state.sorts} onChange={(sorts) => sv.patch({ sorts })} />}
        </Popover>
        {(kanban ? boardable : groupable).length > 0 && (
          <Select aria-label={kanban ? 'Columns from' : 'Group by'} value={groupId ?? ''} onChange={(e) => sv.patch({ groupBy: e.target.value || undefined })} className="w-40"
            items={[...(kanban ? [] : [{ value: '', label: 'No grouping' }]), ...(kanban ? boardable : groupable).map((f) => ({ value: f.id, label: `${kanban ? 'Columns' : 'Group'}: ${f.label}` }))]} />
        )}
        <Popover label="Fields" align="right" width={288} trigger={({ toggle, ref, open }) => <ToolButton ref={ref} onClick={toggle} aria-expanded={open} icon={<Columns3 size={14} aria-hidden />} label="Fields" count={state.hidden.length || undefined} />}>
          {() => <FieldsPanel fields={adapter.fields} state={state} titleId={adapter.config.titleField} patch={sv.patch} />}
        </Popover>
        {sv.dirty && (
          <span className="flex items-center gap-1">
            {sv.active ? <Button size="sm" variant="primary" onClick={sv.save}>Save view</Button> : <Button size="sm" variant="primary" onClick={() => void saveAs()}>Save as view</Button>}
            <Button size="sm" variant="ghost" onClick={sv.discard}>Discard</Button>
          </span>
        )}
        <span className="ml-auto flex items-center gap-2">
          <span className="text-xs tabular-nums text-muted">{rows.length} of {adapter.rows.length}</span>
          {toolbarExtra}
          {adapter.canAdd && adapter.onAdd && <Button size="sm" variant="primary" icon="Plus" onClick={() => adapter.onAdd!()}>New {adapter.noun}</Button>}
        </span>
      </div>

      {adapter.rows.length === 0 ? (
        <EmptyState icon={LAYOUT_META[state.layout].icon} title={`No ${adapter.noun}s yet`} description={adapter.canAdd ? `Add your first ${adapter.noun} to see it here.` : undefined} action={adapter.canAdd && adapter.onAdd ? <Button variant="primary" icon="Plus" onClick={() => adapter.onAdd!()}>New {adapter.noun}</Button> : undefined} />
      ) : rows.length === 0 && !kanban ? (
        <EmptyState icon="SearchX" title={`No ${adapter.noun}s match`} description="Try another search or clear the filters." action={<Button onClick={() => { setSearch(''); sv.patch({ filters: [] }) }}>Clear search and filters</Button>} />
      ) : (
        <Layout {...layoutProps} />
      )}
      <PrefSyncNotice what="Your saved views" />
      <QuickPreview adapter={adapter} row={previewRow} onClose={() => setPreviewId(null)} />
    </div>
  )
}
