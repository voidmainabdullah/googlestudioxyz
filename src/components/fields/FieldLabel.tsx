import type { Field, Module } from '#/types'
import { usePerms } from '#/hooks/useData'
import { toast } from '#/utils/toast'
import { cn } from '#/utils/id'
import { InlineText, type Activate } from './InlineText'
import { renameField, renameOption } from './inlineRename'

const keepName = (message: string) => toast.info('Name kept', message)

/**
 * A field's label (column header, detail label, card label) that its name can be changed on in place. Only roles that may
 * manage fields get the editor; everyone else sees the plain label. The field id never changes.
 */
export function FieldLabel({ module, field, activate = 'click', className }: { module: Module; field: Field; activate?: Activate; className?: string }) {
  const perms = usePerms()
  if (!perms.can('manageFields')) return <span className={cn('min-w-0 truncate', className)}>{field.label}</span>
  return (
    <InlineText value={field.label} label={`Rename field ${field.label}`} activate={activate} className={className} inputClassName="h-6 text-xs font-medium"
      title={activate === 'dblclick' ? 'Double-click to rename' : 'Click to rename'}
      onSave={(v) => { const r = renameField(module.id, field.id, v); if (!r.ok) keepName(r.message) }} />
  )
}

/** One dropdown option's label (a board column, a status chip) renamed in place; the stored option id stays. */
export function OptionLabel({ module, field, optionId, label, activate = 'dblclick', className }: { module: Module; field: Field; optionId: string; label: string; activate?: Activate; className?: string }) {
  const perms = usePerms()
  if (!perms.can('manageFields') || !field.options?.some((o) => o.id === optionId)) return <span className={cn('min-w-0 truncate', className)}>{label}</span>
  return (
    <InlineText value={label} label={`Rename option ${label}`} activate={activate} className={className} inputClassName="h-6 text-[13px] font-medium"
      title={activate === 'dblclick' ? 'Double-click to rename' : 'Click to rename'}
      onSave={(v) => { const r = renameOption(module.id, field.id, optionId, v); if (!r.ok) keepName(r.message) }} />
  )
}
