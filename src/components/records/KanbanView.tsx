import { useMemo } from 'react'
import { differenceInCalendarDays, format, isValid, parseISO } from 'date-fns'
import { Plus } from 'lucide-react'
import type { CrmRecord, Field, Module } from '#/types'
import { recordTitle, type Ctx } from '#/utils/records'
import { EmptyState } from '#/components/ui/misc'
import { InlineField } from '#/components/fields/InlineField'
import { OptionLabel } from '#/components/fields/FieldLabel'
import { KanbanBoard, type CardPriority, type KanbanCard, type KanbanCol } from '#/components/planner/KanbanBoard'
import { usePerms } from '#/hooks/useData'
import { useModuleStore } from '#/stores/moduleStore'
import { promptDialog } from '#/utils/toast'
import { slug } from '#/utils/id'
import { OPTION_COLORS } from '#/utils/fieldTypes'
import { isDoneOption, progressOf, toItem } from '#/planner/model'
import { priorityTone, statusTone } from './boardStatus'
import { RowActions } from './RowActions'
import type { ViewProps } from './viewTypes'

const NONE = '__none'
/** the data key the shared planner (Tasks list, Calendar) orders board cards by; only the Tasks module has it */
const ORDER_KEY = 'board_order'
const TONE_COLOR = { done: 'var(--success)', progress: 'var(--st-progress)', todo: 'var(--muted-2)' } as const
const PRIORITY: Record<string, CardPriority> = { urgent: 'urgent', high: 'high', medium: 'normal', low: 'low' }

/** the fields a card shows as chips and footer items instead of label/value rows */
function cardFields(fields: Field[], groupBy?: string) {
  const rest = fields.filter((f) => f.id !== groupBy)
  return {
    assignee: rest.find((f) => f.type === 'user'),
    due: rest.find((f) => f.type === 'date' || f.type === 'datetime'),
    priority: rest.find((f) => (f.type === 'dropdown' || f.type === 'radio') && /priority|urgency/i.test(f.label + f.name)),
    tags: rest.find((f) => f.type === 'tags' || f.type === 'multiSelect'),
  }
}

const orderOf = (r: CrmRecord) => (typeof r.data[ORDER_KEY] === 'number' ? (r.data[ORDER_KEY] as number) : Number.MAX_SAFE_INTEGER)

function toCard(module: Module, record: CrmRecord, ctx: Ctx, fields: Field[], groupBy: string | undefined, done: boolean, isTasks: boolean): KanbanCard {
  const pick = cardFields(fields, groupBy)
  const used = new Set([groupBy, module.titleFieldId, pick.assignee?.id, pick.due?.id, pick.priority?.id, pick.tags?.id])
  const extra = fields.filter((f) => !used.has(f.id)).slice(0, 2)
  const item = isTasks ? toItem(record) : undefined

  const assigneeIds = item?.assignees.length ? item.assignees : pick.assignee && record.data[pick.assignee.id] ? [String(record.data[pick.assignee.id])] : []
  const assignees = assigneeIds.map((id) => ctx.users.get(id)).filter((u) => !!u).map((u) => ({ name: u.name, color: u.color }))

  const dueRaw = pick.due ? String(record.data[pick.due.id] ?? '') : ''
  const due = dueRaw ? parseISO(dueRaw) : undefined
  const days = due && isValid(due) ? differenceInCalendarDays(due, new Date()) : null

  const priOpt = pick.priority?.options?.find((o) => o.id === String(record.data[pick.priority!.id] ?? ''))
  const tone = priOpt ? priorityTone(priOpt.label) : undefined
  const rawTags = pick.tags ? record.data[pick.tags.id] : undefined
  const tags = Array.isArray(rawTags) ? rawTags.map((t) => pick.tags?.options?.find((o) => o.id === t)?.label ?? String(t)).filter(Boolean) : []

  return {
    id: record.id,
    title: recordTitle(module, record, ctx),
    priority: tone ? PRIORITY[tone] : undefined,
    category: item?.category || undefined,
    tags,
    assignees,
    due: days !== null && due ? format(due, 'MMM d') : undefined,
    dueSoon: !done && days !== null && days >= 0 && days <= 2,
    overdue: !done && days !== null && days < 0,
    progress: item?.subtasks.length ? progressOf(item, []) : undefined,
    done,
    fields: extra.map((f) => ({ id: f.id, label: f.label, value: <InlineField module={module} record={record} field={f} ctx={ctx} surface="card" /> })),
  }
}

/**
 * The Board view: one column per option of the grouping field, cards are the module's real records. Dropping a card in a
 * column writes that option to the record; in the Tasks module the drop also renumbers `board_order`, the order the Tasks
 * list and the Calendar's planner share.
 */
export function KanbanView(props: ViewProps) {
  const { module, records, config, ctx, fields } = props
  const perms = usePerms()
  const field = module.fields.find((f) => f.id === config.groupBy)
  const isTasks = module.system === 'tasks'

  const groups = useMemo(() => {
    if (!field?.options) return []
    const list = field.options.map((o) => ({ id: o.id, name: o.label, color: o.color, done: isDoneOption(o), records: [] as CrmRecord[] }))
    const none = { id: NONE, name: 'No value', color: undefined as string | undefined, done: false, records: [] as CrmRecord[] }
    for (const r of records) {
      const v = String(r.data[field.id] ?? '')
      ;(list.find((c) => c.id === v) ?? none).records.push(r)
    }
    if (isTasks) for (const c of list) c.records.sort((a, b) => orderOf(a) - orderOf(b) || a.createdAt.localeCompare(b.createdAt))
    return none.records.length ? [none, ...list] : list
  }, [field, records, isTasks])

  const columns: KanbanCol[] = useMemo(
    () => groups.map((g) => {
      const tone = statusTone(g.name)
      return { id: g.id, name: g.name, color: g.color ?? (tone ? TONE_COLOR[tone] : undefined), cards: g.records.map((r) => toCard(module, r, ctx, fields, field?.id, g.done, isTasks)) }
    }),
    [groups, module, ctx, fields, field, isTasks],
  )

  if (!field || !(field.type === 'dropdown' || field.type === 'radio')) {
    return <EmptyState icon="Columns3" title="Choose a field to group by" description="Board views need a Dropdown or Radio field. Pick one from the Group menu, or add a status field to this module." />
  }

  const addLabel = /task/i.test(module.name) ? 'Add task' : `Add ${(module.singularName || 'record').toLowerCase()}`
  const canAddGroup = perms.can('manageFields')
  const byId = new Map(records.map((r) => [r.id, r]))

  const onMove = (cardId: string, colId: string, index: number) => {
    const rec = byId.get(cardId)
    if (!rec) return
    const value = colId === NONE ? '' : colId
    const changed = (String(rec.data[field.id] ?? '') || NONE) !== colId
    if (!isTasks || colId === NONE) {
      if (changed) props.onUpdateRecord(rec.id, { [field.id]: value })
      return
    }
    // renumber the destination column so the planner's other views see the same order
    const dest = (groups.find((g) => g.id === colId)?.records ?? []).filter((r) => r.id !== cardId)
    dest.splice(Math.max(0, Math.min(index, dest.length)), 0, rec)
    dest.forEach((r, i) => {
      const order = (i + 1) * 1000
      const patch: Record<string, unknown> = {}
      if (r.id === cardId && changed) patch[field.id] = value
      if (r.data[ORDER_KEY] !== order) patch[ORDER_KEY] = order
      if (Object.keys(patch).length) props.onUpdateRecord(r.id, patch)
    })
  }

  const addGroup = async () => {
    const name = await promptDialog({ title: 'Add group', message: `Adds a new ${field.label.toLowerCase()} option, shown as its own column.`, label: 'Group name', placeholder: 'e.g. In review', confirmLabel: 'Add group',
      validate: (v: string) => {
        const t = v.trim()
        if (!t) return 'Give the group a name'
        if (field.options?.some((o) => o.label.toLowerCase() === t.toLowerCase())) return 'A group with that name already exists'
        return undefined
      } })
    const label = name?.trim()
    if (!label) return
    const taken = new Set((field.options ?? []).map((o) => o.id))
    let id = slug(label) || 'group'
    for (let n = 2; taken.has(id); n++) id = `${slug(label) || 'group'}_${n}`
    const color = OPTION_COLORS[(field.options?.length ?? 0) % OPTION_COLORS.length]
    useModuleStore.getState().updateField(module.id, field.id, { options: [...(field.options ?? []), { id, label, color }] })
  }

  return (
    <KanbanBoard
      label={`${module.name} board`}
      columns={columns}
      onMove={onMove}
      onOpen={props.onOpen}
      onAdd={props.canCreate ? (colId) => props.onAdd({ [field.id]: colId === NONE ? '' : colId }) : undefined}
      addLabel={addLabel}
      disabled={!props.canEdit}
      renderActions={(card) => {
        const rec = byId.get(card.id)
        return rec ? <RowActions module={module} record={rec} onDelete={props.onDelete} /> : null
      }}
      renderColumnName={(col) => <OptionLabel module={module} field={field} optionId={col.id} label={col.name} />}
      trailing={canAddGroup ? (
        <button type="button" onClick={() => void addGroup()} className="flex h-11 w-[220px] shrink-0 items-center gap-1.5 rounded-[16px] border border-dashed border-line px-3 text-[13px] text-muted transition-colors hover:border-line-strong hover:bg-subtle hover:text-fg focus-visible:outline-2 focus-visible:outline-primary">
          <Plus size={14} aria-hidden /> Add group
        </button>
      ) : undefined}
      className="pb-2"
    />
  )
}
