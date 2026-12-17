import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Eye, EyeOff, GripVertical, Trash2 } from 'lucide-react'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Input, Select, Switch } from '#/components/ui/controls'
import { Icon } from '#/components/ui/Icon'
import { PrefSyncNotice } from '#/components/prefs/PrefSyncNotice'
import { useModules, useWorkspace } from '#/hooks/useData'
import { useModuleStore } from '#/stores/moduleStore'
import { toast } from '#/utils/toast'
import { cn } from '#/utils/id'
import {
  addGroup, addItem, holdsItems, moveItem, moveSection, removeGroup, removeItem, renameItem, renameSection, toggleItem, toggleSection, validTarget,
  type SidebarLayout, type SidebarSection,
} from '#/lib/nav/sidebarLayout'
import { SHORTCUT_PAGES, resolveItem } from './sidebarItems'
import { useSidebarLayout } from './useSidebarLayout'

const sensorsConfig = { activationConstraint: { distance: 4 } }

function useListSensors() {
  return useSensors(useSensor(PointerSensor, sensorsConfig), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
}

/** A text field that saves on Enter / blur, so every keystroke isn't a sync. */
function NameInput({ value, placeholder, onCommit, label }: { value: string; placeholder?: string; onCommit: (v: string) => void; label: string }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  const commit = () => { if (v !== value) onCommit(v) }
  return (
    <Input
      value={v}
      placeholder={placeholder}
      aria-label={label}
      maxLength={80}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); (e.target as HTMLInputElement).blur() } if (e.key === 'Escape') setV(value) }}
      className="h-7 min-w-0 flex-1 text-[13px]"
    />
  )
}

function Grip({ label, attrs }: { label: string; attrs: Record<string, unknown> }) {
  return (
    <button type="button" aria-label={label} {...attrs} className="cursor-grab touch-none rounded p-0.5 text-muted hover:text-fg">
      <GripVertical size={14} aria-hidden />
    </button>
  )
}

function EyeToggle({ hidden, name, onClick }: { hidden?: boolean; name: string; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={!hidden} aria-label={hidden ? `Show ${name}` : `Hide ${name}`} title={hidden ? 'Show' : 'Hide'} onClick={onClick} className="rounded p-1 text-muted hover:bg-subtle hover:text-fg">
      {hidden ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
    </button>
  )
}

function ItemRow({ layout, section, itemId, onChange }: { layout: SidebarLayout; section: SidebarSection; itemId: string; onChange: (l: SidebarLayout) => void }) {
  const modules = useModuleStore((s) => s.modules)
  const item = section.items.find((i) => i.id === itemId)!
  const r = resolveItem(item, modules)
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id })
  const targets = layout.sections.filter((s) => holdsItems(s) && s.id !== section.id)
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={cn('flex items-center gap-1.5 rounded-lg bg-app px-1.5 py-1', isDragging && 'relative z-10 shadow-pop', item.hidden && 'opacity-60')}>
      <Grip label={`Reorder ${r.label}`} attrs={{ ...attributes, ...listeners }} />
      <Icon name={r.icon} size={14} className="shrink-0 text-muted" />
      <NameInput value={item.label ?? ''} placeholder={r.original} label={`Name of ${r.label}`} onCommit={(v) => onChange(renameItem(layout, item.id, v))} />
      {r.missing && <span className="shrink-0 text-[11px] text-warning">deleted</span>}
      {targets.length > 0 && (
        <Select aria-label={`Move ${r.label} to`} value="" placeholder="Move to…" className="w-28" onChange={(e) => e.target.value && onChange(moveItem(layout, item.id, e.target.value, Number.MAX_SAFE_INTEGER))}
          items={targets.map((s) => ({ value: s.id, label: s.label }))} />
      )}
      <EyeToggle hidden={item.hidden} name={r.label} onClick={() => onChange(toggleItem(layout, item.id))} />
      <button type="button" aria-label={`Remove ${r.label}`} title="Remove" onClick={() => onChange(removeItem(layout, item.id))} className="rounded p-1 text-muted hover:bg-subtle hover:text-danger"><Trash2 size={13} aria-hidden /></button>
    </li>
  )
}

/** "Add a shortcut": an app page, a module of this workspace, or an https link. */
function AddShortcut({ layout, section, onChange }: { layout: SidebarLayout; section: SidebarSection; onChange: (l: SidebarLayout) => void }) {
  const modules = useModules()
  const [linkOpen, setLinkOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const taken = (kind: string, target: string) => section.items.some((i) => i.kind === kind && i.target === target)
  const items = [
    ...SHORTCUT_PAGES.map((p) => ({ value: `page:${p.path}`, label: p.label, group: 'Pages', disabled: taken('page', p.path) })),
    ...modules.map((m) => ({ value: `module:${m.id}`, label: m.name, group: 'Modules', disabled: taken('module', m.id) })),
    { value: 'link:', label: 'A link…', group: 'Other' },
  ]
  const pick = (v: string) => {
    if (!v) return
    if (v === 'link:') { setLinkOpen(true); return }
    const [kind, ...rest] = v.split(':')
    const target = rest.join(':')
    const page = SHORTCUT_PAGES.find((p) => p.path === target)
    onChange(addItem(layout, section.id, kind === 'module' ? { kind: 'module', target } : { kind: 'page', target, ...(page ? { icon: page.icon } : {}) }))
  }
  const addLink = () => {
    const u = url.trim().startsWith('http') ? url.trim() : `https://${url.trim()}`
    if (!validTarget('link', u)) { toast.error('Use a full https:// address'); return }
    onChange(addItem(layout, section.id, { kind: 'link', target: u, ...(name.trim() ? { label: name.trim() } : {}) }))
    setUrl(''); setName(''); setLinkOpen(false)
  }
  return (
    <div className="space-y-1.5 pt-1">
      <Select aria-label={`Add a shortcut to ${section.label}`} value="" placeholder="+ Add a shortcut" searchable items={items} onChange={(e) => pick(e.target.value)} className="w-full" />
      {linkOpen && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" aria-label="Link address" className="h-7 min-w-40 flex-1 text-[13px]" onKeyDown={(e) => e.key === 'Enter' && addLink()} />
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (optional)" aria-label="Link name" className="h-7 w-32 text-[13px]" onKeyDown={(e) => e.key === 'Enter' && addLink()} />
          <Button size="sm" variant="primary" onClick={addLink}>Add</Button>
          <Button size="sm" variant="ghost" onClick={() => setLinkOpen(false)}>Cancel</Button>
        </div>
      )}
    </div>
  )
}

function SectionCard({ layout, section, onChange, children }: { layout: SidebarLayout; section: SidebarSection; onChange: (l: SidebarLayout) => void; children?: ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: section.id })
  const sensors = useListSensors()
  const onItemDrag = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return
    onChange(moveItem(layout, String(e.active.id), section.id, section.items.findIndex((i) => i.id === e.over!.id)))
  }
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={cn('rounded-xl border border-line bg-surface p-2', isDragging && 'relative z-10 shadow-pop')}>
      <div className={cn('flex items-center gap-1.5', section.hidden && 'opacity-60')}>
        <Grip label={`Reorder ${section.label}`} attrs={{ ...attributes, ...listeners }} />
        <NameInput value={section.label} label={`Name of ${section.label}`} onCommit={(v) => onChange(renameSection(layout, section.id, v))} />
        <span className="shrink-0 text-[11px] text-muted-2">{section.builtin ? (section.builtin === 'shortcuts' ? 'Shortcuts' : 'Built-in') : 'Group'}</span>
        <EyeToggle hidden={section.hidden} name={section.label} onClick={() => onChange(toggleSection(layout, section.id))} />
        {!section.builtin && (
          <button type="button" aria-label={`Delete ${section.label}`} title="Delete group" onClick={() => onChange(removeGroup(layout, section.id))} className="rounded p-1 text-muted hover:bg-subtle hover:text-danger"><Trash2 size={13} aria-hidden /></button>
        )}
      </div>
      {holdsItems(section) && (
        <div className="mt-1.5 pl-6">
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onItemDrag}>
            <SortableContext items={section.items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
              <ul className="space-y-1">
                {section.items.map((i) => <ItemRow key={i.id} layout={layout} section={section} itemId={i.id} onChange={onChange} />)}
              </ul>
            </SortableContext>
          </DndContext>
          {section.items.length === 0 && <p className="px-1 py-1 text-xs text-muted-2">No shortcuts yet.</p>}
          <AddShortcut layout={layout} section={section} onChange={onChange} />
        </div>
      )}
      {children}
    </li>
  )
}

/**
 * Customise the sidebar: rename, reorder (drag), show/hide sections and shortcuts, add page / module / link shortcuts and
 * groups, keep the layout for every workspace or only this one, and go back to the default.
 */
export function SidebarCustomizer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { layout, save, reset, customised, scope, setScope } = useSidebarLayout()
  const ws = useWorkspace()
  const sensors = useListSensors()
  const [newGroup, setNewGroup] = useState('')
  const ids = useMemo(() => layout.sections.map((s) => s.id), [layout])
  const onDrag = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return
    save(moveSection(layout, ids.indexOf(String(e.active.id)), ids.indexOf(String(e.over.id))))
  }
  const add = () => {
    const { layout: next } = addGroup(layout, newGroup || 'New group')
    save(next)
    setNewGroup('')
  }
  return (
    <Modal open={open} onClose={onClose} title="Customize sidebar" description="Rename, reorder, hide and group what the sidebar shows. Drag the handles to reorder." size="lg"
      footer={<>
        <Button variant="ghost" icon="RotateCcw" disabled={!customised} onClick={() => { reset(); toast.success('Sidebar reset to default') }}>Reset to default</Button>
        <Button variant="primary" onClick={onClose}>Done</Button>
      </>}
    >
      <div className="space-y-3">
        {ws && (
          <div className="flex items-center justify-between gap-3 rounded-lg bg-subtle px-3 py-2 text-[13px]">
            <span>
              <span className="font-medium">Only for {ws.name}</span>
              <span className="block text-xs text-muted">{scope === 'workspace' ? 'Other workspaces keep your account-wide layout.' : 'Off: this layout applies to every workspace.'}</span>
            </span>
            <Switch checked={scope === 'workspace'} onChange={(v) => setScope(v ? 'workspace' : 'account')} aria-label="Use this layout only in this workspace" />
          </div>
        )}
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDrag}>
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <ul className="space-y-2">
              {layout.sections.map((s) => <SectionCard key={s.id} layout={layout} section={s} onChange={(l) => save(l)} />)}
            </ul>
          </SortableContext>
        </DndContext>
        <div className="flex items-center gap-2">
          <Input value={newGroup} onChange={(e) => setNewGroup(e.target.value)} placeholder="New group name" aria-label="New group name" maxLength={60} className="h-8 flex-1 text-[13px]" onKeyDown={(e) => e.key === 'Enter' && add()} />
          <Button icon="Plus" onClick={add}>Add group</Button>
        </div>
        <PrefSyncNotice what="Your sidebar" />
      </div>
    </Modal>
  )
}
