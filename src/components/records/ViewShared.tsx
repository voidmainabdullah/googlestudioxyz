import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Trash2 } from 'lucide-react'
import type { Field, FieldType, ViewConfig } from '#/types'
import { usePerms } from '#/hooks/useData'
import { useModuleStore } from '#/stores/moduleStore'
import { createField } from '#/utils/fieldTypes'
import { paginate, type Page } from '#/services/viewData'
import { Button } from '#/components/ui/Button'
import { EmptyState } from '#/components/ui/misc'
import type { ViewProps } from './viewTypes'

/** client-side paging for long lists; the page resets whenever the data set changes size or `resetKey` changes */
export function usePaged<T>(items: T[], size: number, resetKey?: unknown): [Page<T>, (p: number) => void] {
  const [page, setPage] = useState(1)
  useEffect(() => setPage(1), [resetKey, items.length])
  const paged = useMemo(() => paginate(items, page, size), [items, page, size])
  return [paged, setPage]
}

export function Pager({ page, onPage, label = 'records' }: { page: Page<unknown>; onPage: (p: number) => void; label?: string }) {
  if (page.pages <= 1) return null
  return (
    <nav aria-label="Pagination" className="flex items-center justify-between gap-2 px-1 pt-3 text-[13px] text-muted">
      <span>{page.from}–{page.to} of {page.total} {label}</span>
      <span className="flex items-center gap-1">
        <button type="button" aria-label="Previous page" disabled={page.page <= 1} onClick={() => onPage(page.page - 1)} className="rounded-lg p-1.5 hover:bg-subtle disabled:opacity-40 disabled:hover:bg-transparent focus-visible:outline-2 focus-visible:outline-primary"><ChevronLeft size={16} /></button>
        <span className="min-w-16 text-center text-fg">Page {page.page} / {page.pages}</span>
        <button type="button" aria-label="Next page" disabled={page.page >= page.pages} onClick={() => onPage(page.page + 1)} className="rounded-lg p-1.5 hover:bg-subtle disabled:opacity-40 disabled:hover:bg-transparent focus-visible:outline-2 focus-visible:outline-primary"><ChevronRight size={16} /></button>
      </span>
    </nav>
  )
}

/** the small trash button a row / card shows on hover (only when the role may delete) */
export function RowDelete({ id, onDelete, label = 'Move to trash' }: { id: string; onDelete?: (id: string) => void; label?: string }) {
  if (!onDelete) return null
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(e) => { e.stopPropagation(); onDelete(id) }}
      className="rounded-md p-1 text-muted opacity-0 transition hover:bg-danger/10 hover:text-danger group-hover/row:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-primary [@media(hover:none)]:opacity-100"
    >
      <Trash2 size={14} />
    </button>
  )
}

/**
 * Empty state for a view whose module lacks a field type it needs. "Add a … field" creates the field on the module
 * and hands its id back so the view can start using it straight away.
 */
export function NeedField({ props, icon, title, description, type, label, configKey, extra }: {
  props: ViewProps
  icon: string
  title: string
  description: string
  type: FieldType
  label: string
  /** the ViewConfig key the new field is stored under */
  configKey?: keyof ViewConfig
  extra?: ReactNode
}) {
  const perms = usePerms()
  const can = perms.can('manageFields')
  const add = () => {
    const f: Field = createField(type, props.module.fields.length, label)
    useModuleStore.getState().addField(props.module.id, f)
    if (configKey) props.onConfig({ [configKey]: f.id } as Partial<ViewConfig>)
  }
  return (
    <EmptyState
      icon={icon}
      title={title}
      description={can ? description : `${description} Ask an admin to add one.`}
      action={<>{can && <Button variant="primary" icon="Plus" onClick={add}>Add a {label.toLowerCase()} field</Button>}{extra}</>}
    />
  )
}
