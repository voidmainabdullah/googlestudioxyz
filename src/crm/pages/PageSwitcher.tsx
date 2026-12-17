import { Check, ChevronDown } from 'lucide-react'
import type { Module } from '#/types'
import { Menu, type MenuItem } from '#/components/ui/Popover'
import { Button } from '#/components/ui/Button'
import { confirmDialog, promptDialog, toast } from '#/utils/toast'
import { cn } from '#/utils/id'
import type { CustomPage } from '../types'
import { DEFAULT_PAGE, createCustomPage, deleteCustomPage, duplicateCustomPage, saveCustomPage, setPreferredPage } from './store'

/**
 * Default Page | custom pages for a module. The menu creates, renames, duplicates and deletes custom pages and sets the
 * person's preferred page (the one records of this module open on).
 */
export function PageSwitcher({ module, pages, current, preferred, onSelect, onEdit, canManage }: { module: Module; pages: CustomPage[]; current: string; preferred: string; onSelect: (id: string) => void; onEdit: (id: string) => void; canManage: boolean }) {
  const cur = pages.find((p) => p.id === current)
  const create = async () => {
    const name = await promptDialog({ title: `New custom page for ${module.name}`, label: 'Page name', initial: `${module.singularName ?? module.name} overview`, confirmLabel: 'Create' })
    if (!name?.trim()) return
    const p = createCustomPage(module, name)
    onSelect(p.id)
    onEdit(p.id)
  }
  const rename = async () => {
    if (!cur) return
    const name = await promptDialog({ title: 'Rename page', label: 'Page name', initial: cur.name, confirmLabel: 'Rename' })
    if (name?.trim()) saveCustomPage(cur.id, { name: name.trim() })
  }
  const remove = async () => {
    if (!cur) return
    if (!(await confirmDialog({ title: `Delete “${cur.name}”?`, message: 'Only the page layout is deleted; record data is not touched.', confirmLabel: 'Delete page', danger: true }))) return
    deleteCustomPage(cur.id)
    onSelect(DEFAULT_PAGE)
  }
  const items: MenuItem[] = [
    { label: preferred === current ? 'This is your default page' : 'Use as my default page', icon: 'Star', checked: preferred === current, disabled: preferred === current, onClick: () => { setPreferredPage(module.id, current); toast.success('Default page set', `${module.name} records now open on “${cur?.name ?? 'Default page'}”.`) } },
    ...(canManage ? [
      { divider: true },
      { label: 'New custom page', icon: 'Plus', onClick: () => void create() },
      ...(cur ? [
        { label: 'Edit layout', icon: 'LayoutTemplate', onClick: () => onEdit(cur.id) },
        { label: 'Rename', icon: 'Pencil', onClick: () => void rename() },
        { label: 'Duplicate', icon: 'Copy', onClick: () => { const p = duplicateCustomPage(cur.id); if (p) { onSelect(p.id); toast.success('Page duplicated', p.name) } } },
        { divider: true },
        { label: 'Delete page', icon: 'Trash2', danger: true, onClick: () => void remove() },
      ] : []),
    ] : []),
  ]
  return (
    <div className="flex min-w-0 items-center gap-1">
      <div role="tablist" aria-label="Page layout" className="scroll-thin flex min-w-0 items-center gap-1 overflow-x-auto rounded-lg bg-subtle p-0.5">
        {[{ id: DEFAULT_PAGE, name: 'Default page' }, ...pages].map((p) => (
          <button key={p.id} role="tab" type="button" aria-selected={p.id === current} onClick={() => onSelect(p.id)} className={cn('inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1 text-[13px] font-medium transition', p.id === current ? 'bg-surface text-fg shadow-sm' : 'text-muted hover:text-fg')}>
            {p.name}
            {p.id === preferred && <Check size={12} className="text-primary" aria-label="(your default)" />}
          </button>
        ))}
      </div>
      <Menu align="right" width={230} items={items} trigger={({ toggle, ref }) => <Button ref={ref} size="xs" variant="ghost" onClick={toggle} iconRight={<ChevronDown size={13} />} aria-label="Page options">Pages</Button>} />
      {canManage && cur && <Button size="xs" variant="ghost" icon="LayoutTemplate" onClick={() => onEdit(cur.id)}>Edit layout</Button>}
    </div>
  )
}
