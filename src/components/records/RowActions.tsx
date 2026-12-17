import type { CrmRecord, Module } from '#/types'
import { recordContext } from '#/lib/actions'
import { ActionsMenu } from '#/components/actions/ActionsMenu'
import { useGo } from '#/components/layout/AppLink'
import type { MenuItem } from '#/components/ui/Menu'
import { recordPath } from '#/crm/components/RecordChip'

/** A row / card's three-dot menu: open the full page, the module's context actions, then "Move to trash" when the role may delete. */
export function RowActions({ module, record, onDelete }: { module: Module; record: CrmRecord; onDelete?: (id: string) => void }) {
  const go = useGo()
  const extra: MenuItem[] = [
    { label: 'Open full page', icon: 'ExternalLink', onClick: () => go(recordPath(module.id, record.id)) },
    ...(onDelete ? [{ divider: true }, { label: 'Move to trash', icon: 'Trash2', danger: true, onClick: () => onDelete(record.id) }] : []),
  ]
  return (
    // the panel is portalled, so its clicks still bubble to the row through React; keep them from opening the record
    <span onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} className="shrink-0 opacity-0 transition group-hover/row:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
      <ActionsMenu context={recordContext(module, record)} extraItems={extra} label="Record actions" size={14} triggerClassName="p-1" />
    </span>
  )
}
