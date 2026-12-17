import { useMemo, useState } from 'react'
import { ChevronsUpDown, LayoutDashboard, Menu as MenuIcon, X } from 'lucide-react'
import type { Module } from '#/types'
import type { PreviewWorld } from '#/genius/preview/world'
import { useForms, useModule } from '#/hooks/useData'
import { useRecordStore } from '#/stores/recordStore'
import { useDashboardStore } from '#/stores/collections'
import { useUiStore } from '#/stores/uiStore'
import { cn } from '#/utils/id'
import { recordTitle } from '#/utils/records'
import { toast } from '#/utils/toast'
import { Icon } from '#/components/ui/Icon'
import { Select } from '#/components/ui/controls'
import { EmptyState, PageHeader, Tabs } from '#/components/ui/misc'
import { Toasts, ConfirmHost } from '#/components/ui/Overlays'
import { LogoIcon } from '#/components/brand/Logo'
import { RecordsView } from '#/components/records/RecordsView'
import { RecordDrawer } from '#/components/records/RecordDrawer'
import { NewRecordModal } from '#/components/records/NewRecordModal'
import { FormRenderer } from '#/components/fields/FormRenderer'
import { DashboardGrid } from '#/builders/DashboardBuilder/DashboardGrid'
import { OVERVIEW_PAGE } from './protocol'

const noop = () => {}

/**
 * The generated CRM inside the preview frame: the same chrome as the real app (a dark rounded sidebar with the logo, the
 * workspace pill, the navigation rows and a highlighted active row) around the REAL pages: the records view with all its view
 * modes, the record form and drawer, the dashboard grid. Everything reads the frame's own in-memory stores (see sandbox.ts).
 */
export function PreviewShell({ world, page, onPage }: { world: PreviewWorld; page: string; onPage: (aiId: string) => void }) {
  const [drawer, setDrawer] = useState(false)
  const storeOf = useMemo(() => new Map(Object.entries(world.aiIds).map(([s, a]) => [a, s])), [world.aiIds])
  const aiOf = (id: string) => world.aiIds[id] ?? id
  const modules = useMemo(() => new Map(world.config.modules.map((m) => [m.id, m])), [world])
  const current = page === OVERVIEW_PAGE ? undefined : modules.get(storeOf.get(page) ?? page)
  const records = useRecordStore((s) => s.records)
  const count = (id: string) => records.filter((r) => r.moduleId === id && !r.deletedAt).length

  const go = (id: string) => {
    onPage(id === OVERVIEW_PAGE ? OVERVIEW_PAGE : aiOf(id))
    setDrawer(false)
  }

  const nav = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2.5 px-2 pt-1 pb-3">
        <LogoIcon size={28} bare className="shrink-0" />
        <span className="text-[15px] font-semibold tracking-tight text-white">Zedue</span>
        <button type="button" aria-label="Close menu" onClick={() => setDrawer(false)} className="ml-auto rounded-lg p-1.5 text-white/60 hover:bg-white/10 md:hidden"><X size={16} /></button>
      </div>
      <div className="mb-3 flex items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 text-[13px] text-white" data-geni-skip="">
        <span className="size-2 shrink-0 rounded-full bg-[#818cf8]" />
        <span className="min-w-0 flex-1 truncate font-medium">{world.name}</span>
        <ChevronsUpDown size={13} className="shrink-0 text-white/50" />
      </div>
      <nav aria-label="Preview navigation" className="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto pr-0.5">
        <NavRow active={page === OVERVIEW_PAGE} onClick={() => go(OVERVIEW_PAGE)} label="Overview" icon={<LayoutDashboard size={16} />} />
        {world.nav.map((g) => (
          <div key={g.label} className="space-y-0.5">
            <div className="px-2.5 pb-1 text-[11px] font-semibold tracking-wider text-white/40 uppercase">{g.label}</div>
            {g.moduleIds.map((id) => {
              const m = modules.get(id)
              if (!m) return null
              return <NavRow key={id} active={current?.id === id} onClick={() => go(id)} label={m.name} icon={<Icon name={m.icon} size={16} />} count={count(id)} marker={{ id, label: m.name }} />
            })}
          </div>
        ))}
      </nav>
      <div className="mt-2 flex items-center gap-2 border-t border-white/10 px-2 pt-3 text-[12px] text-white/50" data-geni-skip="">
        <span className="flex size-6 items-center justify-center rounded-full bg-white/15 text-[11px] font-semibold text-white">A</span>
        <span className="min-w-0 flex-1 truncate">Alex Morgan</span>
      </div>
    </div>
  )

  return (
    <div className="flex h-screen min-h-0 bg-app text-fg" data-geni-root="">
      <aside className="hidden w-[236px] shrink-0 p-2 pr-0 md:block">
        <div className="h-full rounded-2xl bg-[#212121] p-3 shadow-sm">{nav}</div>
      </aside>
      {drawer && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-black/55" onClick={() => setDrawer(false)} />
          <aside className="absolute inset-y-0 left-0 w-[270px] max-w-[86vw] p-2"><div className="h-full rounded-2xl bg-[#212121] p-3 shadow-pop">{nav}</div></aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 px-3 md:hidden">
          <button type="button" aria-label="Open menu" onClick={() => setDrawer(true)} className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-fg"><MenuIcon size={17} /></button>
          <span className="truncate text-[13px] font-medium">{current?.name ?? 'Overview'}</span>
        </header>
        <main className="scroll-thin relative min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          {current ? <ModuleScreen key={current.id} module={current} /> : <OverviewScreen world={world} onOpen={go} count={count} />}
        </main>
      </div>
      <RecordDrawer />
      <NewRecordModal />
      <Toasts />
      <ConfirmHost />
    </div>
  )
}

function NavRow({ active, onClick, label, icon, count, marker }: { active: boolean; onClick: () => void; label: string; icon: React.ReactNode; count?: number; marker?: { id: string; label: string } }) {
  const props = marker ? { 'data-geni-kind': 'module', 'data-geni-atomic': '', 'data-geni-module': marker.id, 'data-geni-label': `Module: ${marker.label}` } : {}
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      {...props}
      className={cn('group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition', active ? 'bg-white/12 text-white' : 'text-white/60 hover:bg-white/6 hover:text-white')}
    >
      <span className="flex size-[18px] shrink-0 items-center justify-center">{icon}</span>
      <span className="flex-1 truncate">{label}</span>
      {count != null && <span className="text-[11px] text-white/40 tabular-nums">{count}</span>}
      {active && <span className="size-1.5 rounded-full bg-[#818cf8]" aria-hidden />}
    </button>
  )
}

function OverviewScreen({ world, onOpen, count }: { world: PreviewWorld; onOpen: (id: string) => void; count: (id: string) => number }) {
  const dashboards = useDashboardStore((s) => s.items)
  const dash = dashboards[0]
  const mods = world.nav.flatMap((g) => g.moduleIds).map((id) => world.config.modules.find((m) => m.id === id)).filter((m): m is Module => !!m)
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title={dash?.name ?? 'Overview'} description={`${world.name}: a live preview with sample data. Nothing here is saved.`} icon="LayoutDashboard" />
      {dash?.widgets.length ? (
        <DashboardGrid widgets={dash.widgets} editing={false} onChange={noop} onConfigure={noop} />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {mods.map((m) => (
            <button key={m.id} type="button" onClick={() => onOpen(m.id)} data-geni-kind="module" data-geni-atomic="" data-geni-module={m.id} data-geni-label={`Module: ${m.name}`} className="flex items-center gap-3 rounded-xl border border-line bg-surface p-4 text-left transition hover:border-line-strong">
              <span className="flex size-9 items-center justify-center rounded-lg bg-subtle"><Icon colorful name={m.icon} size={17} /></span>
              <span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-medium">{m.name}</span><span className="text-xs text-muted">{count(m.id)} records</span></span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

type Tab = 'records' | 'form'

function ModuleScreen({ module }: { module: Module }) {
  const live = useModule(module.id) ?? module
  const forms = useForms(module.id)
  const [tab, setTab] = useState<Tab>('records')
  const [formId, setFormId] = useState('')
  const startNew = useUiStore((s) => s.startNewRecord)
  const form = forms.find((f) => f.id === formId) ?? forms[0]
  return (
    <div className="mx-auto max-w-6xl" data-geni-kind="module" data-geni-module={live.id} data-geni-label={`Module: ${live.name}`}>
      <PageHeader title={live.name} icon={live.icon} description={live.description} />
      <Tabs<Tab>
        colorful
        className="mb-5"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'records', label: 'Records', icon: 'Table2' },
          { id: 'form', label: 'Form', icon: 'FormInput' },
        ]}
      />
      {tab === 'records' && <RecordsView module={live} />}
      {tab === 'form' && (
        <div className="max-w-3xl space-y-4">
          {forms.length > 1 && (
            <Select aria-label="Form" value={form?.id} onChange={(e) => setFormId(e.target.value)}>
              {forms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </Select>
          )}
          {live.fields.length === 0 ? (
            <EmptyState icon="FormInput" title="No fields yet" description="This module has no fields to fill in." />
          ) : (
            <div className="rounded-xl border border-line bg-surface p-5">
              {form && <h2 className="mb-4 text-[15px] font-medium">{form.name}</h2>}
              <FormRenderer
                key={form?.id ?? 'default'}
                module={live}
                formId={form?.id}
                formName={form?.name}
                sections={form?.sections}
                submitLabel={form?.submitLabel ?? 'Create'}
                onSubmit={(data) => {
                  const res = useRecordStore.getState().create(live.id, data)
                  if (res.record) {
                    toast.success(`${live.name.replace(/s$/, '')} added`, `${recordTitle(live, res.record)} is in the preview's sample data only.`)
                    setTab('records')
                  } else toast.error('Could not save', Object.values(res.errors)[0])
                }}
                footerExtra={<button type="button" onClick={() => startNew(live.id)} className="text-[13px] text-link hover:underline">Open as a pop-up</button>}
              />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
