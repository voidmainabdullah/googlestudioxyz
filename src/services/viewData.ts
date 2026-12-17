import { addDays, differenceInCalendarDays, eachDayOfInterval, format, startOfDay, startOfWeek, subDays } from 'date-fns'
import type { Activity, CrmRecord, Field, Module, User } from '#/types'
import { groupRecords, recordTitle, safeDate, toIds, type Ctx, type Group } from '#/utils/records'
import { statusTone } from '#/components/records/boardStatus'

/**
 * Pure data logic behind the record views (Timeline, Workload, Mind Map, Team, Dashboard, Activity, paging).
 * Nothing here touches React or a store: the views feed it the same filtered / sorted records every other view shows,
 * which is what keeps an edit in one view visible in all of them.
 */

// ---- picking fields ----------------------------------------------------------------------------------------------

export const dateFieldsOf = (m: Module): Field[] => m.fields.filter((f) => f.type === 'date' || f.type === 'datetime')
const choiceFields = (m: Module): Field[] => m.fields.filter((f) => (f.type === 'dropdown' || f.type === 'radio') && f.options?.length)

export function statusField(m: Module): Field | undefined {
  const c = choiceFields(m)
  return c.find((f) => /status|stage|state/i.test(`${f.name} ${f.label}`)) ?? c[0]
}

/** the person / owner field: a User field first, then a dropdown that reads like an owner */
export function assigneeField(m: Module, id?: string): Field | undefined {
  const byId = id ? m.fields.find((f) => f.id === id) : undefined
  if (byId) return byId
  const users = m.fields.filter((f) => f.type === 'user')
  return users.find((f) => /assign|owner/i.test(`${f.name} ${f.label}`)) ?? users[0] ?? choiceFields(m).find((f) => /assign|owner|rep\b|agent/i.test(`${f.name} ${f.label}`))
}

export function estimateField(m: Module, id?: string): Field | undefined {
  const byId = id ? m.fields.find((f) => f.id === id && (f.type === 'number' || f.type === 'currency' || f.type === 'percentage')) : undefined
  if (byId) return byId
  return m.fields.find((f) => f.type === 'number' && /estimate|hours?|effort|points?|duration|time/i.test(`${f.name} ${f.label}`))
}

/** the chosen (else first) Date field is the start / due date; an end date is only used when one was picked */
export function pickDates(m: Module, startId?: string, endId?: string): { start?: Field; end?: Field } {
  const dates = dateFieldsOf(m)
  const start = dates.find((f) => f.id === startId) ?? dates[0]
  const end = dates.find((f) => f.id === endId)
  return { start, end: end && end.id !== start?.id ? end : undefined }
}

/** the date that says when something is due: the chosen field, else one named due / deadline, else the first Date field */
export function dueField(m: Module, id?: string): Field | undefined {
  const dates = dateFieldsOf(m)
  return dates.find((f) => f.id === id) ?? dates.find((f) => /due|deadline/i.test(`${f.name} ${f.label}`)) ?? dates[0]
}

/** who a record belongs to for a person field: [key, label, color] ("" key = nobody) */
export function personOf(field: Field, r: CrmRecord, ctx: Ctx): { key: string; label: string; color?: string } {
  const raw = r.data[field.id]
  const id = field.type === 'user' || field.type === 'relationship' ? toIds(raw)[0] : String(raw ?? '')
  if (!id) return { key: '', label: 'Unassigned' }
  if (field.type === 'user') {
    const u = ctx.users.get(id)
    return { key: id, label: u?.name ?? 'Unknown user', color: u?.color }
  }
  const o = field.options?.find((x) => x.id === id)
  return { key: id, label: o?.label ?? id, color: o?.color }
}

export function isDone(m: Module, r: CrmRecord): boolean {
  const f = statusField(m)
  if (!f) return false
  const o = f.options?.find((x) => x.id === String(r.data[f.id] ?? ''))
  return !!o && statusTone(o.label) === 'done'
}

// ---- paging ------------------------------------------------------------------------------------------------------

export interface Page<T> {
  items: T[]
  page: number
  pages: number
  total: number
  /** 1-based position of the first / last row on this page (0 when empty) */
  from: number
  to: number
}

export function paginate<T>(items: T[], page: number, size: number): Page<T> {
  const total = items.length
  const pages = Math.max(1, Math.ceil(total / Math.max(1, size)))
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages)
  const start = (p - 1) * size
  const slice = items.slice(start, start + size)
  return { items: slice, page: p, pages, total, from: total ? start + 1 : 0, to: start + slice.length }
}

// ---- Timeline: date-range bars on swim lanes -----------------------------------------------------------------------

export interface LaneItem {
  record: CrmRecord
  start: Date
  end: Date
  /** the sub-row inside its lane, so overlapping bars never sit on top of each other */
  row: number
}
export interface Lane {
  key: string
  label: string
  color?: string
  items: LaneItem[]
  rows: number
  /** records of this lane without a start date */
  unscheduled: CrmRecord[]
}

/** greedy interval packing: sorted by start, each bar goes on the first sub-row that is free */
export function packRows<T extends { start: Date; end: Date }>(items: T[]): (T & { row: number })[] {
  const rowEnds: number[] = []
  return [...items]
    .sort((a, b) => a.start.getTime() - b.start.getTime() || a.end.getTime() - b.end.getTime())
    .map((it) => {
      let row = rowEnds.findIndex((e) => e < it.start.getTime())
      if (row < 0) row = rowEnds.length
      rowEnds[row] = it.end.getTime()
      return { ...it, row }
    })
}

export function buildLanes(m: Module, records: CrmRecord[], o: { laneFieldId?: string; startFieldId?: string; endFieldId?: string }, ctx: Ctx): { lanes: Lane[]; min?: Date; max?: Date; scheduled: number; unscheduled: number } {
  const { start, end } = pickDates(m, o.startFieldId, o.endFieldId)
  const laneField = o.laneFieldId ? m.fields.find((f) => f.id === o.laneFieldId) : (statusField(m) ?? assigneeField(m))
  const groups: Group[] = groupRecords(m, records, laneField?.id, ctx)
  let min: Date | undefined
  let max: Date | undefined
  let scheduled = 0
  let unscheduled = 0
  const lanes: Lane[] = []
  for (const g of groups) {
    if (!g.records.length) continue
    const raw: Omit<LaneItem, 'row'>[] = []
    const loose: CrmRecord[] = []
    for (const r of g.records) {
      const s = start ? safeDate(r.data[start.id]) : null
      if (!s) {
        loose.push(r)
        continue
      }
      let e = end ? safeDate(r.data[end.id]) : null
      if (!e || e < s) e = s
      const item = { record: r, start: startOfDay(s), end: startOfDay(e) }
      raw.push(item)
      if (!min || item.start < min) min = item.start
      if (!max || item.end > max) max = item.end
    }
    const items = packRows(raw)
    scheduled += items.length
    unscheduled += loose.length
    lanes.push({ key: g.key, label: g.label, color: g.color, items, rows: items.reduce((n, i) => Math.max(n, i.row + 1), 0), unscheduled: loose })
  }
  return { lanes, min, max, scheduled, unscheduled }
}

// ---- Workload: per-person load against capacity -------------------------------------------------------------------

export interface WorkloadBucket {
  start: Date
  load: number
  capacity: number
  /** load / capacity (0 when capacity is 0) */
  ratio: number
  recordIds: string[]
}
export interface WorkloadRow {
  key: string
  label: string
  color?: string
  total: number
  peak: number
  buckets: WorkloadBucket[]
}
export interface WorkloadModel {
  rows: WorkloadRow[]
  buckets: Date[]
  unit: 'h' | 'records'
  /** capacity of one bucket */
  capacity: number
  unscheduled: CrmRecord[]
}
export interface WorkloadOptions {
  assigneeFieldId?: string
  startFieldId?: string
  endFieldId?: string
  estimateFieldId?: string
  bucket: 'day' | 'week'
  /** capacity per person per working day */
  capacity?: number
  from: Date
  /** how many buckets to show */
  count?: number
}

const isWorkday = (d: Date) => d.getDay() !== 0 && d.getDay() !== 6

/** the days a record's work lands on: its working days between start and end (every day when the range has none) */
export function spreadDays(start: Date, end: Date): Date[] {
  const all = eachDayOfInterval({ start, end: end < start ? start : end })
  const work = all.filter(isWorkday)
  return work.length ? work : all
}

export function bucketStart(d: Date, bucket: 'day' | 'week'): Date {
  return bucket === 'week' ? startOfWeek(d, { weekStartsOn: 1 }) : startOfDay(d)
}

/**
 * Each record contributes its estimate (hours) - or 1 when the module has no estimate field / the record has none - spread
 * evenly over the working days between its start and end date. A bucket's capacity is the per-day capacity times its working days
 * (1 for a day, 5 for a week).
 */
export function buildWorkload(m: Module, records: CrmRecord[], o: WorkloadOptions, ctx: Ctx): WorkloadModel {
  const person = assigneeField(m, o.assigneeFieldId)
  const { start, end } = pickDates(m, o.startFieldId, o.endFieldId)
  const est = estimateField(m, o.estimateFieldId)
  const unit: 'h' | 'records' = est ? 'h' : 'records'
  const perDay = o.capacity && o.capacity > 0 ? o.capacity : unit === 'h' ? 8 : 3
  const count = o.count ?? (o.bucket === 'week' ? 8 : 14)
  const first = bucketStart(o.from, o.bucket)
  const buckets = Array.from({ length: count }, (_, i) => addDays(first, i * (o.bucket === 'week' ? 7 : 1)))
  const capacity = o.bucket === 'week' ? perDay * 5 : perDay
  const index = new Map(buckets.map((b, i) => [b.getTime(), i]))

  const rows = new Map<string, WorkloadRow>()
  const rowFor = (key: string, label: string, color?: string) => {
    let r = rows.get(key)
    if (!r) {
      r = { key, label, color, total: 0, peak: 0, buckets: buckets.map((b) => ({ start: b, load: 0, capacity, ratio: 0, recordIds: [] })) }
      rows.set(key, r)
    }
    return r
  }
  // people with no work yet still get a row, so spare capacity is visible
  if (person?.type === 'user') for (const u of ctx.users.values()) rowFor(u.id, u.name, u.color)
  else if (person?.options) for (const op of person.options) rowFor(op.id, op.label, op.color)

  const unscheduled: CrmRecord[] = []
  for (const r of records) {
    const s = start ? safeDate(r.data[start.id]) : null
    if (!s) {
      unscheduled.push(r)
      continue
    }
    const e = end ? safeDate(r.data[end.id]) : null
    const days = spreadDays(startOfDay(s), startOfDay(e && e > s ? e : s))
    const raw = est ? Number(r.data[est.id]) : NaN
    const amount = Number.isFinite(raw) && raw > 0 ? raw : 1
    const share = amount / days.length
    const who = person ? personOf(person, r, ctx) : { key: '', label: 'Unassigned', color: undefined }
    const row = rowFor(who.key || '__none', who.label, who.color)
    const touched = new Set<number>()
    for (const d of days) {
      const i = index.get(bucketStart(d, o.bucket).getTime())
      if (i === undefined) continue
      row.buckets[i].load += share
      touched.add(i)
    }
    for (const i of touched) row.buckets[i].recordIds.push(r.id)
  }
  const out = [...rows.values()]
  for (const r of out) {
    for (const b of r.buckets) {
      b.load = Math.round(b.load * 100) / 100
      b.ratio = b.capacity > 0 ? b.load / b.capacity : 0
    }
    r.total = Math.round(r.buckets.reduce((n, b) => n + b.load, 0) * 100) / 100
    r.peak = r.buckets.reduce((n, b) => Math.max(n, b.ratio), 0)
  }
  out.sort((a, b) => (a.key === '__none' ? 1 : b.key === '__none' ? -1 : b.total - a.total || a.label.localeCompare(b.label)))
  // an empty "Unassigned" row is noise
  return { rows: out.filter((r) => r.key !== '__none' || r.total > 0), buckets, unit, capacity, unscheduled }
}

export type LoadLevel = 'free' | 'ok' | 'full' | 'over'
export function loadLevel(ratio: number): LoadLevel {
  if (ratio <= 0) return 'free'
  if (ratio < 0.8) return 'ok'
  if (ratio <= 1) return 'full'
  return 'over'
}

// ---- Mind map -------------------------------------------------------------------------------------------------------

export interface MindNode {
  id: string
  label: string
  kind: 'root' | 'branch' | 'leaf' | 'more'
  color?: string
  recordId?: string
  /** records under this node */
  count: number
  children: MindNode[]
}

export const MIND_LEAF_LIMIT = 20

/** module -> grouping field values -> records. `showAll` holds branch ids whose full leaf list is expanded. */
export function buildMindTree(m: Module, records: CrmRecord[], groupFieldId: string | undefined, ctx: Ctx, showAll: ReadonlySet<string> = new Set(), limit = MIND_LEAF_LIMIT): MindNode {
  const leaf = (r: CrmRecord, parent: string): MindNode => ({ id: `${parent}/${r.id}`, label: recordTitle(m, r, ctx) || 'Untitled', kind: 'leaf', recordId: r.id, count: 1, children: [] })
  const field = groupFieldId ? m.fields.find((f) => f.id === groupFieldId) : undefined
  const root: MindNode = { id: 'root', label: m.name, kind: 'root', color: m.color, count: records.length, children: [] }
  if (!field) {
    root.children = leavesWithMore(records, 'root', showAll, limit, leaf)
    return root
  }
  root.children = groupRecords(m, records, field.id, ctx)
    .filter((g) => g.records.length)
    .map((g) => {
      const id = `g:${g.key}`
      return { id, label: g.label, kind: 'branch' as const, color: g.color, count: g.records.length, children: leavesWithMore(g.records, id, showAll, limit, leaf) }
    })
  return root
}

function leavesWithMore(records: CrmRecord[], parent: string, showAll: ReadonlySet<string>, limit: number, leaf: (r: CrmRecord, p: string) => MindNode): MindNode[] {
  const visible = showAll.has(parent) ? records : records.slice(0, limit)
  const nodes = visible.map((r) => leaf(r, parent))
  if (visible.length < records.length) nodes.push({ id: `${parent}:more`, label: `+${records.length - visible.length} more`, kind: 'more', count: records.length - visible.length, children: [] })
  return nodes
}

export interface MindPos {
  node: MindNode
  parentId?: string
  depth: number
  x: number
  y: number
  /** has children that are currently hidden */
  collapsed: boolean
}
export interface MindLayout {
  nodes: MindPos[]
  edges: { from: string; to: string }[]
  width: number
  height: number
}

/** a left-to-right tree: depth sets x, leaves stack down the y axis, parents centre on their children. Collapsed nodes show no children. */
export function layoutMindMap(root: MindNode, collapsed: ReadonlySet<string> = new Set(), colW = 230, rowH = 36, nodeW = 190): MindLayout {
  const nodes: MindPos[] = []
  const edges: { from: string; to: string }[] = []
  let row = 0
  const place = (n: MindNode, depth: number, parentId?: string): number => {
    const hidden = collapsed.has(n.id) && n.children.length > 0
    const kids = hidden ? [] : n.children
    let y: number
    const idx = nodes.length
    nodes.push({ node: n, parentId, depth, x: depth * colW, y: 0, collapsed: hidden })
    if (!kids.length) y = row++ * rowH
    else {
      const ys = kids.map((k) => {
        edges.push({ from: n.id, to: k.id })
        return place(k, depth + 1, n.id)
      })
      y = (ys[0] + ys[ys.length - 1]) / 2
    }
    nodes[idx].y = y
    return y
  }
  place(root, 0)
  return { nodes, edges, width: Math.max(...nodes.map((n) => n.x)) + nodeW, height: Math.max(row, 1) * rowH }
}

// ---- Team ------------------------------------------------------------------------------------------------------------

export interface TeamMember {
  key: string
  label: string
  user?: User
  color?: string
  total: number
  open: number
  done: number
  overdue: number
  /** open records, soonest due first */
  openRecords: CrmRecord[]
}

export function buildTeam(m: Module, records: CrmRecord[], users: User[], o: { assigneeFieldId?: string; dueFieldId?: string; now?: Date }, ctx: Ctx): { members: TeamMember[]; field?: Field } {
  const field = assigneeField(m, o.assigneeFieldId)
  if (!field) return { members: [] }
  const due = dueField(m, o.dueFieldId)
  const today = startOfDay(o.now ?? new Date())
  const rows = new Map<string, TeamMember>()
  const rowFor = (key: string, label: string, color?: string, user?: User) => {
    let r = rows.get(key)
    if (!r) {
      r = { key, label, color, user, total: 0, open: 0, done: 0, overdue: 0, openRecords: [] }
      rows.set(key, r)
    }
    return r
  }
  if (field.type === 'user') for (const u of users) rowFor(u.id, u.name, u.color, u)
  else for (const op of field.options ?? []) rowFor(op.id, op.label, op.color)
  const dueAt = (r: CrmRecord) => (due ? safeDate(r.data[due.id])?.getTime() ?? Infinity : Infinity)
  for (const r of records) {
    const who = personOf(field, r, ctx)
    const row = rowFor(who.key || '__none', who.label, who.color, ctx.users.get(who.key))
    row.total++
    if (isDone(m, r)) row.done++
    else {
      row.open++
      row.openRecords.push(r)
      const d = due ? safeDate(r.data[due.id]) : null
      if (d && startOfDay(d) < today) row.overdue++
    }
  }
  const members = [...rows.values()]
  for (const mem of members) mem.openRecords.sort((a, b) => dueAt(a) - dueAt(b))
  members.sort((a, b) => (a.key === '__none' ? 1 : b.key === '__none' ? -1 : b.open - a.open || b.total - a.total || a.label.localeCompare(b.label)))
  return { members: members.filter((x) => x.key !== '__none' || x.total > 0), field }
}

// ---- Activity ----------------------------------------------------------------------------------------------------------

export type ActivityKind = 'created' | 'updated' | 'deleted' | 'other'
export const activityKind = (a: Pick<Activity, 'action'>): ActivityKind =>
  a.action === 'record_created' ? 'created' : a.action === 'record_updated' ? 'updated' : a.action === 'record_deleted' || a.action === 'record_purged' ? 'deleted' : 'other'

/** the record events of one module, newest first, optionally narrowed to a kind and a text query */
export function moduleActivity(all: Activity[], moduleId: string, o: { kind?: ActivityKind | 'all'; query?: string } = {}): Activity[] {
  const q = (o.query ?? '').trim().toLowerCase()
  return all
    .filter((a) => a.entity === 'record' && a.moduleId === moduleId)
    .filter((a) => !o.kind || o.kind === 'all' || activityKind(a) === o.kind)
    .filter((a) => !q || a.description.toLowerCase().includes(q))
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
}

export function groupByDay(items: Activity[], now = new Date()): { day: string; label: string; items: Activity[] }[] {
  const today = startOfDay(now)
  const out: { day: string; label: string; items: Activity[] }[] = []
  for (const a of items) {
    const d = safeDate(a.timestamp)
    if (!d) continue
    const day = format(d, 'yyyy-MM-dd')
    let g = out.find((x) => x.day === day)
    if (!g) {
      const diff = differenceInCalendarDays(today, d)
      g = { day, label: diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : format(d, 'EEEE, MMM d'), items: [] }
      out.push(g)
    }
    g.items.push(a)
  }
  return out
}

// ---- Dashboard ---------------------------------------------------------------------------------------------------------

export interface Slice {
  key: string
  label: string
  value: number
  color?: string
}
export interface DashboardModel {
  total: number
  createdLast7: number
  createdLast30: number
  updatedLast7: number
  overdue: number
  /** share of records in a "done" status, 0-100 (null without a status field) */
  completion: number | null
  /** records created per day over the last 30 days */
  series: { day: string; label: string; value: number }[]
  breakdowns: { field: Field; slices: Slice[] }[]
  numeric?: { field: Field; sum: number; avg: number; max: number; count: number }
}

export function buildDashboard(m: Module, records: CrmRecord[], ctx: Ctx, now = new Date()): DashboardModel {
  const today = startOfDay(now)
  const since = (n: number) => subDays(today, n - 1).getTime()
  const created = (r: CrmRecord) => safeDate(r.createdAt)?.getTime() ?? 0
  const days = Array.from({ length: 30 }, (_, i) => subDays(today, 29 - i))
  const counts = new Map(days.map((d) => [format(d, 'yyyy-MM-dd'), 0]))
  for (const r of records) {
    const k = format(safeDate(r.createdAt) ?? new Date(0), 'yyyy-MM-dd')
    if (counts.has(k)) counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  const status = statusField(m)
  const due = dueField(m)
  const overdue = due ? records.filter((r) => !isDone(m, r) && (safeDate(r.data[due.id]) ?? new Date(8.64e15)) < today).length : 0
  const cats = [status, ...choiceFields(m).filter((f) => f.id !== status?.id), ...m.fields.filter((f) => f.type === 'user' || f.type === 'yesNo')].filter((f): f is Field => !!f).slice(0, 3)
  const breakdowns = cats.map((field) => ({
    field,
    slices: groupRecords(m, records, field.id, ctx)
      .filter((g) => g.records.length)
      .map((g) => ({ key: g.key, label: g.label, value: g.records.length, color: g.color })),
  }))
  const numField = m.fields.find((f) => f.type === 'currency') ?? m.fields.find((f) => f.type === 'number')
  let numeric: DashboardModel['numeric']
  if (numField) {
    const vals = records.map((r) => r.data[numField.id]).filter((v) => v !== '' && v != null && Number.isFinite(Number(v))).map(Number)
    if (vals.length) numeric = { field: numField, sum: vals.reduce((a, b) => a + b, 0), avg: vals.reduce((a, b) => a + b, 0) / vals.length, max: Math.max(...vals), count: vals.length }
  }
  const doneCount = records.filter((r) => isDone(m, r)).length
  return {
    total: records.length,
    createdLast7: records.filter((r) => created(r) >= since(7)).length,
    createdLast30: records.filter((r) => created(r) >= since(30)).length,
    updatedLast7: records.filter((r) => (safeDate(r.updatedAt)?.getTime() ?? 0) >= since(7)).length,
    overdue,
    completion: status && records.length ? Math.round((doneCount / records.length) * 100) : null,
    series: days.map((d) => ({ day: format(d, 'yyyy-MM-dd'), label: format(d, 'MMM d'), value: counts.get(format(d, 'yyyy-MM-dd')) ?? 0 })),
    breakdowns,
    numeric,
  }
}
