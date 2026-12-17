import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CornerDownLeft, Search } from 'lucide-react'
import { useUiStore } from '#/stores/uiStore'
import { useSettingsStore } from '#/stores/settingsStore'
import { useAllModules, useCtx, usePerms, useRecords, useWsId } from '#/hooks/useData'
import { recordTitle, displayValue, valueOf } from '#/utils/records'
import { ACCOUNT_SECTIONS, EXTRA_PAGES, MAIN_NAV, WORKSPACE_SECTIONS } from '#/services/navService'
import { Icon } from '#/components/ui/Icon'
import { cn } from '#/utils/id'
import { useGo } from './AppLink'

interface Result {
  id: string
  group: string
  label: string
  sub?: string
  icon: string
  run: () => void
}

export function CommandPalette() {
  const open = useUiStore((s) => s.commandOpen)
  const setOpen = useUiStore((s) => s.setCommandOpen)
  const showRecord = useUiStore((s) => s.showRecord)
  const modules = useAllModules()
  const records = useRecords()
  const ctx = useCtx()
  const perms = usePerms()
  const ws = useWsId()
  const addRecent = useSettingsStore((s) => s.addRecent)
  const openSettings = useUiStore((s) => s.openSettings)
  const openAdvancedSearch = useUiStore((s) => s.openAdvancedSearch)
  const go = useGo()
  const [q, setQ] = useState('')
  const [idx, setIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        useUiStore.getState().setCommandOpen(!useUiStore.getState().commandOpen)
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])

  useEffect(() => {
    if (open) {
      setQ('')
      setIdx(0)
      setTimeout(() => inputRef.current?.focus(), 30)
    }
  }, [open])

  const results = useMemo<Result[]>(() => {
    const s = q.trim().toLowerCase()
    const out: Result[] = []
    const actions: Result[] = [
      { id: 'a-studio', group: 'Actions', label: 'Describe a CRM in Genius Studio', icon: 'Sparkles', run: () => go('/genius') },
      { id: 'a-projects', group: 'Actions', label: 'Open my projects', icon: 'FolderKanban', run: () => go('/projects') },
      { id: 'a-module', group: 'Actions', label: 'Create a new module', icon: 'Box', run: () => go('/module-builder') },
      { id: 'a-template', group: 'Actions', label: 'Browse template library', icon: 'LayoutTemplate', run: () => go('/templates') },
      { id: 'a-backup', group: 'Actions', label: 'Backup & restore', icon: 'Download', run: () => openSettings('import-export') },
      { id: 'a-search', group: 'Actions', label: 'Advanced data search', sub: 'Filters, plain-words ask and saved searches', icon: 'Search', run: () => openAdvancedSearch(q.trim()) },
    ]
    const pages: Result[] = [
      ...[...MAIN_NAV, ...EXTRA_PAGES].map((p) => ({ id: `p-${p.key}`, group: 'Pages', label: p.label, sub: 'Page', icon: p.icon, run: () => go(p.path) })),
      ...ACCOUNT_SECTIONS.map((p) => ({ id: `as-${p.id}`, group: 'Settings', label: p.label, sub: `Account settings · ${p.about ?? ''}`, icon: p.icon, run: () => openSettings(p.id) })),
      ...WORKSPACE_SECTIONS.map((p) => ({ id: `ws-${p.id}`, group: 'Settings', label: p.label, sub: `Workspace settings · ${p.about ?? ''}`, icon: p.icon, run: () => go(`/workspace-settings?section=${p.id}`) })),
    ]
    const mods: Result[] = modules.filter((m) => perms.canModule(m, 'view')).map((m) => ({ id: `m-${m.id}`, group: 'Modules', label: m.name, sub: m.description, icon: m.icon, run: () => go(`/m/${m.id}`) }))
    if (!s) return [...mods.slice(0, 6), ...pages.slice(0, MAIN_NAV.length), ...actions.filter((a) => a.id !== 'a-search')]
    const match = (r: Result) => r.label.toLowerCase().includes(s) || (r.sub ?? '').toLowerCase().includes(s)
    out.push(...mods.filter(match), ...pages.filter(match), ...actions.filter(match))
    let n = 0
    for (const r of records) {
      if (n >= 25) break
      const m = ctx.modules.get(r.moduleId)
      if (!m || m.archived || !perms.canModule(m, 'view')) continue
      const title = recordTitle(m, r, ctx)
      const hit = title.toLowerCase().includes(s) || m.fields.some((f) => f.type !== 'password' && displayValue(f, valueOf(m, r, f, ctx), ctx).toLowerCase().includes(s))
      if (!hit) continue
      n++
      out.push({ id: `r-${r.id}`, group: 'Records', label: title, sub: m.name, icon: m.icon, run: () => { addRecent(ws, { moduleId: m.id, recordId: r.id, label: title }); showRecord(m.id, r.id) } })
    }
    return out
  }, [q, modules, records, ctx, perms, ws, go, setOpen, addRecent, showRecord, openSettings, openAdvancedSearch])

  if (!open || typeof document === 'undefined') return null
  const exec = (r?: Result) => {
    if (!r) return
    setOpen(false)
    r.run()
  }

  let last = ''
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-start justify-center p-4 pt-[12vh]" role="dialog" aria-modal="true" aria-label="Search">
      <div className="absolute inset-0 bg-black/60" onClick={() => setOpen(false)} />
      <div className="pop-in relative w-full max-w-xl overflow-hidden rounded-xl border border-line bg-surface shadow-pop">
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search size={16} className="text-muted" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => { setQ(e.target.value); setIdx(0) }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(i + 1, results.length - 1)) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)) }
              else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); openAdvancedSearch(q.trim()) }
              else if (e.key === 'Enter') exec(results[idx])
              else if (e.key === 'Escape') setOpen(false)
            }}
            placeholder="Search modules, records, tools and actions…"
            className="h-12 flex-1 bg-transparent text-sm outline-none"
            aria-label="Search"
          />
          <kbd className="rounded border border-line px-1.5 py-0.5 text-[10px] text-muted">ESC</kbd>
        </div>
        <div className="border-b border-line p-2">
          <button type="button" onClick={() => openAdvancedSearch(q.trim())} className="flex w-full items-center gap-3 rounded-lg border border-line bg-app px-3 py-2 text-left text-sm transition hover:border-line-strong hover:bg-subtle focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-white"><Icon name="Search" size={15} /></span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">Advanced data search</span>
              <span className="block truncate text-xs text-muted">Filters, plain-words ask and saved searches across every module</span>
            </span>
            <kbd className="hidden shrink-0 rounded border border-line px-1.5 py-0.5 text-[10px] text-muted sm:block">Ctrl ↵</kbd>
          </button>
        </div>
        <div className="scroll-thin max-h-[50vh] overflow-y-auto p-2">
          {results.length === 0 && <div className="px-3 py-8 text-center text-sm text-muted">No results for “{q}”.</div>}
          {results.map((r, i) => {
            const header = r.group !== last
            last = r.group
            return (
              <div key={r.id}>
                {header && <div className="px-2 pt-2 pb-1 section-label">{r.group}</div>}
                <button type="button" onMouseEnter={() => setIdx(i)} onClick={() => exec(r)} className={cn('flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm', i === idx ? 'bg-subtle' : 'hover:bg-subtle')}>
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-subtle text-muted"><Icon name={r.icon} size={15} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{r.label}</span>
                    {r.sub && <span className="block truncate text-xs text-muted">{r.sub}</span>}
                  </span>
                  {i === idx && <CornerDownLeft size={13} className="text-muted" />}
                </button>
              </div>
            )
          })}
        </div>
      </div>
    </div>,
    document.body,
  )
}
