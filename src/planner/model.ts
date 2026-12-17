import { addDays, addMinutes, differenceInCalendarDays, format, parseISO } from 'date-fns'
import type { CrmRecord, Field, Module, SelectOption } from '#/types'
import { makeOptions } from '#/utils/fieldTypes'
import { expandOccurrences, parseRecurrence, type Recurrence } from '#/scheduling/recurrence'

/**
 * Tasks, calendar events, meetings and Kanban cards are ALL records of the workspace's system Tasks module. Every view reads
 * and writes those records, so a due date set in the task popup is on the calendar, and a card dragged on the board changes the
 * task's status. Fields below are added to that module when missing (nothing existing is removed or renamed); list-shaped
 * details (subtasks, extra assignees, links) live in record data keys that no field owns.
 */
export type PlannerKind = 'task' | 'event' | 'meeting'
export type SubtaskStatus = 'pending' | 'in_progress' | 'completed'
export interface Subtask { id: string; title: string; category: string; status: SubtaskStatus; due: string }
export interface PlannerLink { moduleId: string; recordId: string; label: string }
export interface MeetingInfo {
  provider?: 'zoom' | 'google_meet' | ''
  joinUrl?: string
  passcode?: string
  meetingId?: string
  videoMeetingId?: string
  bookingId?: string
  status?: 'scheduled' | 'cancelled'
  participants?: { email: string; name?: string }[]
}

export interface PlannerItem {
  record: CrmRecord
  id: string
  kind: PlannerKind
  title: string
  status: string
  priority: string
  /** YYYY-MM-DD */
  due: string
  /** YYYY-MM-DD, first day of a multi-day task */
  start: string
  /** local wall clock YYYY-MM-DDTHH:mm */
  startAt: string
  endAt: string
  allDay: boolean
  assignees: string[]
  tags: string[]
  description: string
  category: string
  subtasks: Subtask[]
  links: PlannerLink[]
  meeting: MeetingInfo
  recurrence: Recurrence | null
  boardOrder: number
  joinUrl: string
}

export const KIND_OPTIONS = makeOptions(['Task', 'Event', 'Meeting'])

export function plannerFields(startOrder: number): Field[] {
  let o = startOrder
  const f = (x: Omit<Field, 'order' | 'width'> & { width?: Field['width'] }): Field => ({ width: 'half', ...x, order: o++ })
  return [
    f({ id: 'kind', name: 'kind', label: 'Type', type: 'dropdown', options: KIND_OPTIONS, defaultValue: 'task' }),
    f({ id: 'start', name: 'start', label: 'Start date', type: 'date' }),
    f({ id: 'start_at', name: 'start_at', label: 'Starts', type: 'datetime' }),
    f({ id: 'end_at', name: 'end_at', label: 'Ends', type: 'datetime' }),
    f({ id: 'all_day', name: 'all_day', label: 'All day', type: 'yesNo' }),
    f({ id: 'tags', name: 'tags', label: 'Tags', type: 'tags', width: 'full' }),
    f({ id: 'category', name: 'category', label: 'Category', type: 'shortText' }),
    f({ id: 'join_url', name: 'join_url', label: 'Meeting link', type: 'website' }),
  ]
}

/** Fields the planner needs that the module does not have yet (by id). */
export function missingPlannerFields(m: Pick<Module, 'fields'>): Field[] {
  const have = new Set(m.fields.map((f) => f.id))
  const next = Math.max(0, ...m.fields.map((f) => f.order)) + 1
  return plannerFields(next).filter((f) => !have.has(f.id))
}

const s = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v))
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])
const ymd = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : '')
const wall = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) ? v.slice(0, 16) : '')

export function toItem(r: CrmRecord): PlannerItem {
  const d = r.data
  const kind = d.kind === 'event' || d.kind === 'meeting' ? d.kind : 'task'
  const assignees = [...new Set([s(d.assignee), ...arr<string>(d.assignees).map(s)].filter(Boolean))]
  return {
    record: r, id: r.id, kind, title: s(d.title) || 'Untitled', status: s(d.status) || 'to_do', priority: s(d.priority), due: ymd(d.due), start: ymd(d.start),
    startAt: wall(d.start_at), endAt: wall(d.end_at), allDay: d.all_day === true, assignees,
    tags: arr<unknown>(d.tags).map(s).filter(Boolean), description: s(d.notes), category: s(d.category),
    subtasks: arr<Subtask>(d.subtasks).filter((x) => x && typeof x === 'object' && typeof x.id === 'string'),
    links: arr<PlannerLink>(d.links).filter((x) => x && typeof x.recordId === 'string'),
    meeting: d.meeting && typeof d.meeting === 'object' ? (d.meeting as MeetingInfo) : {},
    recurrence: parseRecurrence(d.recurrence), boardOrder: typeof d.board_order === 'number' ? d.board_order : Number.MAX_SAFE_INTEGER,
    joinUrl: s(d.join_url) || s((d.meeting as MeetingInfo | undefined)?.joinUrl),
  }
}

/** Fields of the item that map onto record data. `assignees[0]` stays the classic single Assignee. */
export interface ItemPatch {
  kind?: PlannerKind; title?: string; status?: string; priority?: string; due?: string; start?: string; startAt?: string; endAt?: string; allDay?: boolean
  assignees?: string[]; tags?: string[]; description?: string; category?: string; subtasks?: Subtask[]; links?: PlannerLink[]; meeting?: MeetingInfo
  recurrence?: Recurrence | null; boardOrder?: number; joinUrl?: string
}

export function toData(p: ItemPatch): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (p.kind !== undefined) out.kind = p.kind
  if (p.title !== undefined) out.title = p.title
  if (p.status !== undefined) out.status = p.status
  if (p.priority !== undefined) out.priority = p.priority
  if (p.due !== undefined) out.due = p.due
  if (p.start !== undefined) out.start = p.start
  if (p.startAt !== undefined) out.start_at = p.startAt
  if (p.endAt !== undefined) out.end_at = p.endAt
  if (p.allDay !== undefined) out.all_day = p.allDay
  if (p.assignees !== undefined) {
    out.assignee = p.assignees[0] ?? ''
    out.assignees = p.assignees
  }
  if (p.tags !== undefined) out.tags = p.tags
  if (p.description !== undefined) out.notes = p.description
  if (p.category !== undefined) out.category = p.category
  if (p.subtasks !== undefined) out.subtasks = p.subtasks
  if (p.links !== undefined) {
    out.links = p.links
    out.related = p.links.map((l) => l.label).join(', ')
  }
  if (p.meeting !== undefined) out.meeting = p.meeting
  if (p.recurrence !== undefined) out.recurrence = p.recurrence
  if (p.boardOrder !== undefined) out.board_order = p.boardOrder
  if (p.joinUrl !== undefined) out.join_url = p.joinUrl
  return out
}

/* ------------------------------------------------------------------ status helpers */

export const isDoneOption = (o: SelectOption) => o.id === 'done' || /^(done|complete|completed|closed)$/i.test(o.label)
export function doneStatusId(options: SelectOption[]): string {
  return options.find(isDoneOption)?.id ?? 'done'
}
export const isDone = (item: PlannerItem, options: SelectOption[]) => {
  const o = options.find((x) => x.id === item.status)
  return o ? isDoneOption(o) : item.status === 'done'
}

export function progressOf(item: PlannerItem, options: SelectOption[]): number | undefined {
  if (item.subtasks.length) return Math.round((item.subtasks.filter((t) => t.status === 'completed').length / item.subtasks.length) * 100)
  return isDone(item, options) ? 100 : undefined
}

/* ------------------------------------------------------------------ calendar mapping */

export interface CalEvent {
  key: string
  recordId: string
  title: string
  start: Date
  end: Date
  allDay: boolean
  color: string
  kind: PlannerKind | 'record'
  done: boolean
  /** an occurrence of a repeating series: dragging it moves the whole series */
  recurring: boolean
  /** records of other modules are shown but edited in their own module */
  readOnly?: boolean
  moduleId?: string
  subtitle?: string
}

export const PRIORITY_COLOR: Record<string, string> = { urgent: '#ea4335', high: '#f29900', medium: '#3ea1ff', low: '#9aa0a6' }
export const KIND_COLOR: Record<PlannerKind, string> = { task: '#34a853', event: '#7b68ee', meeting: '#00a3bf' }

export const parseWall = (v: string) => parseISO(v)
export const toWall = (d: Date) => format(d, "yyyy-MM-dd'T'HH:mm")
export const toYmd = (d: Date) => format(d, 'yyyy-MM-dd')

/** The calendar entries of one item inside [from, to). Tasks show on their due date (spanning from Start date when set). */
export function itemEvents(item: PlannerItem, done: boolean, from: Date, to: Date): CalEvent[] {
  const color = done ? '#9aa0a6' : item.kind === 'task' ? (PRIORITY_COLOR[item.priority] ?? KIND_COLOR.task) : item.meeting.status === 'cancelled' ? '#9aa0a6' : KIND_COLOR[item.kind]
  const base = { recordId: item.id, title: item.title, color, kind: item.kind, done, recurring: !!item.recurrence }
  if (item.startAt) {
    const start = parseWall(item.startAt)
    const end = item.endAt ? parseWall(item.endAt) : addMinutes(start, 30)
    const dur = Math.max(15 * 60000, end.getTime() - start.getTime())
    if (item.allDay) {
      const s0 = parseISO(toYmd(start))
      const days = Math.max(1, differenceInCalendarDays(end, start) + 1)
      return expandOccurrences(s0, days * 86400000, item.recurrence, from, to).map((d) => ({ ...base, key: `${item.id}::${d.toISOString()}`, start: d, end: addDays(d, days), allDay: true }))
    }
    return expandOccurrences(start, dur, item.recurrence, from, to).map((d) => ({ ...base, key: `${item.id}::${d.toISOString()}`, start: d, end: new Date(d.getTime() + dur), allDay: false }))
  }
  const first = item.start || item.due
  const last = item.due || item.start
  if (!first) return []
  const a = parseISO(first <= last ? first : last)
  const b = addDays(parseISO(first <= last ? last : first), 1)
  if (a >= to || b <= from) return []
  return [{ ...base, key: `${item.id}::${a.toISOString()}`, start: a, end: b, allDay: true }]
}

/** The record change for an entry dragged (or resized) to a new time. Keeps tasks' due date in step with the calendar. */
export function movePatch(item: PlannerItem, ev: Pick<CalEvent, 'start' | 'end' | 'allDay'>, to: { start: Date; end: Date; allDay: boolean }): ItemPatch {
  if (item.startAt && !to.allDay) {
    const shift = to.start.getTime() - ev.start.getTime()
    const s0 = new Date(parseWall(item.startAt).getTime() + shift)
    const dur = to.end.getTime() - to.start.getTime()
    const p: ItemPatch = { startAt: toWall(s0), endAt: toWall(new Date(s0.getTime() + dur)), allDay: false }
    if (item.kind === 'task') p.due = toYmd(s0)
    return p
  }
  if (!to.allDay) {
    // an all-day task dropped on an hour becomes a timed block on that day
    return { startAt: toWall(to.start), endAt: toWall(to.end), allDay: false, ...(item.kind === 'task' ? { due: toYmd(to.start), start: '' } : {}) }
  }
  const days = differenceInCalendarDays(to.start, ev.start)
  const spanDays = Math.max(1, differenceInCalendarDays(to.end, to.start))
  if (item.startAt) {
    const s0 = addDays(parseISO(toYmd(parseWall(item.startAt))), days)
    return { startAt: toWall(s0), endAt: toWall(addMinutes(addDays(s0, spanDays - 1), 23 * 60 + 59)), allDay: true, ...(item.kind === 'task' ? { due: toYmd(s0) } : {}) }
  }
  const startYmd = toYmd(to.start)
  const dueYmd = toYmd(addDays(to.start, spanDays - 1))
  return spanDays > 1 || item.start ? { start: startYmd, due: dueYmd } : { due: dueYmd }
}