import { describe, expect, it } from 'vitest'
import { activityKind, assigneeField, buildDashboard, buildLanes, buildMindTree, buildTeam, buildWorkload, bucketStart, groupByDay, isDone, layoutMindMap, loadLevel, moduleActivity, packRows, paginate, spreadDays } from '#/services/viewData'
import { boundsOf, clusterPoints, fitView, geoFilter, geoPoints, guessLngField, inBounds, locationFields, lookupPlace, parseLatLng, pickGeoField, pointFor, project, unproject } from '#/services/geo'
import { makeCtx } from '#/utils/records'
import { newView } from '#/services/defaults'
import type { Activity, CrmRecord, Field, Module, User } from '#/types'

const f = (id: string, type: Field['type'], extra: Partial<Field> = {}): Field => ({ id, name: id, label: extra.label ?? id[0].toUpperCase() + id.slice(1), type, width: 'half', order: 0, ...extra }) as Field
const opt = (id: string, label: string) => ({ id, label })

const module = {
  id: 'm1', workspaceId: 'w1', name: 'Tasks', color: '#5b4de0', icon: 'CheckSquare', order: 0, titleFieldId: 'title',
  fields: [
    f('title', 'shortText', { label: 'Task' }),
    f('status', 'dropdown', { label: 'Status', options: [opt('todo', 'To Do'), opt('doing', 'In Progress'), opt('done', 'Done')] }),
    f('assignee', 'user', { label: 'Assignee' }),
    f('start', 'date', { label: 'Start' }),
    f('due', 'date', { label: 'Due' }),
    f('est', 'number', { label: 'Estimate (h)' }),
  ],
} as unknown as Module

const users: User[] = [
  { id: 'u1', name: 'Ada Lovelace', email: 'ada@example.com', roleId: 'r', color: '#111', createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'u2', name: 'Grace Hopper', email: 'grace@example.com', roleId: 'r', color: '#222', createdAt: '2026-01-01T00:00:00.000Z' },
]
let n = 0
const rec = (data: Record<string, unknown>, extra: Partial<CrmRecord> = {}): CrmRecord => ({ id: `r${++n}`, workspaceId: 'w1', moduleId: 'm1', data, createdAt: '2026-11-10T09:00:00.000Z', updatedAt: '2026-11-10T09:00:00.000Z', ...extra }) as CrmRecord
const ctxFor = (records: CrmRecord[]) => makeCtx([module], records, users)
const day = (s: string) => new Date(`${s}T00:00:00`)

describe('paginate', () => {
  const items = Array.from({ length: 95 }, (_, i) => i)
  it('slices pages and reports positions', () => {
    const p = paginate(items, 2, 40)
    expect(p.items[0]).toBe(40)
    expect(p.items).toHaveLength(40)
    expect([p.page, p.pages, p.total, p.from, p.to]).toEqual([2, 3, 95, 41, 80])
    expect(paginate(items, 3, 40).items).toHaveLength(15)
  })
  it('clamps out-of-range pages and handles empty lists', () => {
    expect(paginate(items, 99, 40).page).toBe(3)
    expect(paginate(items, 0, 40).page).toBe(1)
    const e = paginate([], 1, 10)
    expect([e.pages, e.from, e.to, e.items.length]).toEqual([1, 0, 0, 0])
  })
})

describe('Timeline lanes', () => {
  it('packs overlapping bars onto separate sub-rows and reuses a free row', () => {
    const packed = packRows([
      { id: 'a', start: day('2026-11-02'), end: day('2026-11-06') },
      { id: 'b', start: day('2026-11-04'), end: day('2026-11-08') },
      { id: 'c', start: day('2026-11-09'), end: day('2026-11-10') },
    ])
    expect(Object.fromEntries(packed.map((p) => [p.id, p.row]))).toEqual({ a: 0, b: 1, c: 0 })
  })
  it('groups by the lane field, keeps dates in range and separates unscheduled records', () => {
    const records = [
      rec({ title: 'A', status: 'todo', start: '2026-11-02', due: '2026-11-04' }),
      rec({ title: 'B', status: 'todo', start: '2026-11-03', due: '2026-11-03' }),
      rec({ title: 'C', status: 'done', start: '2026-11-20' }),
      rec({ title: 'D', status: 'doing' }),
    ]
    const m = buildLanes(module, records, { laneFieldId: 'status', startFieldId: 'start', endFieldId: 'due' }, ctxFor(records))
    expect(m.lanes.map((l) => [l.label, l.items.length, l.unscheduled.length, l.rows])).toEqual([['To Do', 2, 0, 2], ['In Progress', 0, 1, 0], ['Done', 1, 0, 1]])
    expect(m.scheduled).toBe(3)
    expect(m.unscheduled).toBe(1)
    expect(m.min).toEqual(day('2026-11-02'))
    expect(m.max).toEqual(day('2026-11-20'))
  })
  it('lanes by assignee name', () => {
    const records = [rec({ title: 'A', assignee: 'u1', start: '2026-11-02' }), rec({ title: 'B', assignee: 'u2', start: '2026-11-03' }), rec({ title: 'C', start: '2026-11-03' })]
    const m = buildLanes(module, records, { laneFieldId: 'assignee', startFieldId: 'start' }, ctxFor(records))
    expect(m.lanes.map((l) => l.label).sort()).toEqual(['Ada Lovelace', 'Grace Hopper', 'No value'])
  })
})

describe('Workload math', () => {
  const monday = day('2026-11-09')
  const records = [
    rec({ title: 'Big', assignee: 'u1', start: '2026-11-09', due: '2026-11-13', est: 10 }), // 2h on each of 5 workdays
    rec({ title: 'Quick', assignee: 'u1', start: '2026-11-09', est: 4 }), // 4h on Monday
    rec({ title: 'Nobody', start: '2026-11-10' }), // no estimate -> counts 1, unassigned
    rec({ title: 'Undated', assignee: 'u2' }),
  ]
  const ctx = ctxFor(records)
  const base = { assigneeFieldId: 'assignee', startFieldId: 'start', endFieldId: 'due', estimateFieldId: 'est', from: monday }

  it('spreads estimates over working days, per day', () => {
    const m = buildWorkload(module, records, { ...base, bucket: 'day', count: 5 }, ctx)
    const ada = m.rows.find((r) => r.key === 'u1')!
    expect(ada.buckets.map((b) => b.load)).toEqual([6, 2, 2, 2, 2])
    expect(ada.total).toBe(14)
    expect(m.capacity).toBe(8)
    expect(m.unit).toBe('h')
    expect(ada.buckets[0].ratio).toBeCloseTo(0.75)
    expect(ada.buckets[0].recordIds).toHaveLength(2)
  })
  it('rolls days into weeks with a 5-day capacity', () => {
    const m = buildWorkload(module, records, { ...base, bucket: 'week', count: 2 }, ctx)
    const ada = m.rows.find((r) => r.key === 'u1')!
    expect(ada.buckets.map((b) => b.load)).toEqual([14, 0])
    expect(m.capacity).toBe(40)
    expect(ada.peak).toBeCloseTo(14 / 40)
  })
  it('puts unassigned work on its own row, lists dateless records and keeps idle people visible', () => {
    const m = buildWorkload(module, records, { ...base, bucket: 'day', count: 5 }, ctx)
    expect(m.rows.map((r) => r.label)).toEqual(['Ada Lovelace', 'Grace Hopper', 'Unassigned'])
    expect(m.rows[2].buckets[1].load).toBe(1)
    expect(m.rows[1].total).toBe(0)
    expect(m.unscheduled.map((r) => r.data.title)).toEqual(['Undated'])
  })
  it('counts records when the module has no estimate field and honours a custom capacity', () => {
    const noEst = { ...module, fields: module.fields.filter((x) => x.id !== 'est') } as Module
    const m = buildWorkload(noEst, records, { assigneeFieldId: 'assignee', startFieldId: 'start', bucket: 'day', capacity: 2, from: monday, count: 3 }, makeCtx([noEst], records, users))
    expect(m.unit).toBe('records')
    expect(m.capacity).toBe(2)
    expect(m.rows.find((r) => r.key === 'u1')!.buckets[0]).toMatchObject({ load: 2, ratio: 1 })
  })
  it('spreads a weekend-only range over its own days, and levels the load', () => {
    expect(spreadDays(day('2026-11-14'), day('2026-11-15'))).toHaveLength(2)
    expect(spreadDays(day('2026-11-13'), day('2026-11-16'))).toHaveLength(2)
    expect(bucketStart(day('2026-11-12'), 'week')).toEqual(monday)
    expect(['free', 'ok', 'full', 'over']).toEqual([0, 0.5, 0.9, 1.2].map(loadLevel))
    expect(loadLevel(1)).toBe('full')
  })
})

describe('Mind map tree', () => {
  const many = Array.from({ length: 25 }, (_, i) => rec({ title: `T${i}`, status: 'todo' }))
  const other = [rec({ title: 'D1', status: 'done' }), rec({ title: 'N1' })]
  const records = [...many, ...other]
  const ctx = ctxFor(records)
  it('is module -> grouping values -> records, skipping empty groups', () => {
    const t = buildMindTree(module, records, 'status', ctx)
    expect([t.kind, t.label, t.count]).toEqual(['root', 'Tasks', 27])
    expect(t.children.map((c) => [c.label, c.count])).toEqual([['To Do', 25], ['Done', 1], ['No value', 1]])
    expect(t.children[1].children[0]).toMatchObject({ kind: 'leaf', label: 'D1' })
  })
  it('caps leaves with a "+N more" node that expands', () => {
    const t = buildMindTree(module, records, 'status', ctx)
    const todo = t.children[0]
    expect(todo.children).toHaveLength(21)
    expect(todo.children[20]).toMatchObject({ kind: 'more', label: '+5 more' })
    const all = buildMindTree(module, records, 'status', ctx, new Set([todo.id]))
    expect(all.children[0].children).toHaveLength(25)
  })
  it('hangs records straight off the root without a grouping field', () => {
    const t = buildMindTree(module, other, undefined, ctxFor(other))
    expect(t.children.map((c) => c.kind)).toEqual(['leaf', 'leaf'])
  })
  it('lays nodes out by depth, centres parents and hides collapsed children', () => {
    const t = buildMindTree(module, other, 'status', ctxFor(other))
    const l = layoutMindMap(t, new Set(), 200, 40, 150)
    const at = (id: string) => l.nodes.find((x) => x.node.id === id)!
    expect(at('root').x).toBe(0)
    expect(at('g:done').x).toBe(200)
    expect(l.nodes.filter((x) => x.node.kind === 'leaf').every((x) => x.x === 400)).toBe(true)
    expect(l.edges).toHaveLength(l.nodes.length - 1)
    const kids = t.children.map((c) => at(c.id).y)
    expect(at('root').y).toBe((kids[0] + kids[kids.length - 1]) / 2)
    expect(l.width).toBe(550)
    const collapsed = layoutMindMap(t, new Set(['g:done']), 200, 40, 150)
    expect(collapsed.nodes.length).toBe(l.nodes.length - 1)
    expect(collapsed.nodes.find((x) => x.node.id === 'g:done')!.collapsed).toBe(true)
  })
})

describe('Map geo logic', () => {
  const geoModule = {
    ...module,
    fields: [f('title', 'shortText'), f('where', 'address', { label: 'Address' }), f('coords', 'shortText', { label: 'Location' }), f('lat', 'number', { label: 'Latitude' }), f('lng', 'number', { label: 'Longitude' })],
  } as unknown as Module
  it('parses coordinates in several shapes and rejects bad ones', () => {
    expect(parseLatLng('51.5074, -0.1278')).toEqual({ lat: 51.5074, lng: -0.1278 })
    expect(parseLatLng('51.5 -0.12')).toEqual({ lat: 51.5, lng: -0.12 })
    expect(parseLatLng({ latitude: 10, longitude: 20 })).toEqual({ lat: 10, lng: 20 })
    expect(parseLatLng([48.85, 2.35])).toEqual({ lat: 48.85, lng: 2.35 })
    expect(parseLatLng('91, 0')).toBeNull()
    expect(parseLatLng('not a place')).toBeNull()
    expect(parseLatLng('')).toBeNull()
  })
  it('looks places up offline by city, country or an address containing a city', () => {
    expect(lookupPlace('Leeds')).toMatchObject({ lat: expect.closeTo(53.8, 1) })
    expect(lookupPlace('  PARIS ')?.lng).toBeCloseTo(2.35, 1)
    expect(lookupPlace('', '123 Park Road, Leeds, UK')?.lat).toBeCloseTo(53.8, 1)
    expect(lookupPlace('Narnia')).toBeNull()
    expect(lookupPlace('', 'Somewhere', 'Japan')?.lat).toBeCloseTo(36.2, 1)
  })
  it('finds location fields and places records from address, text and lat/lng pairs', () => {
    expect(locationFields(geoModule).map((x) => x.id)).toEqual(['where', 'coords', 'lat'])
    expect(guessLngField(geoModule, geoModule.fields[3])?.id).toBe('lng')
    expect(pickGeoField(geoModule)?.id).toBe('lat')
    const a = rec({ where: { street: '1 High St', city: 'Dubai', country: 'UAE' } })
    const b = rec({ coords: '40.7128, -74.006' })
    const c = rec({ lat: 35.68, lng: 139.65 })
    const d = rec({ where: { street: 'x' } })
    expect(pointFor(geoModule, a, geoModule.fields[1])).toMatchObject({ source: 'place' })
    expect(pointFor(geoModule, b, geoModule.fields[2])).toEqual({ lat: 40.7128, lng: -74.006, source: 'coords' })
    expect(pointFor(geoModule, c, geoModule.fields[3])).toEqual({ lat: 35.68, lng: 139.65, source: 'coords' })
    expect(pointFor(geoModule, d, geoModule.fields[1])).toBeNull()
    const r = geoPoints(geoModule, [a, b, d], geoModule.fields[1])
    expect(r.points.map((p) => p.id)).toEqual([a.id])
    expect(r.unlocated.map((x) => x.id)).toEqual([b.id, d.id])
    expect(geoPoints(geoModule, [a], undefined).unlocated).toHaveLength(1)
  })
  it('filters points by the visible bounds, including across the antimeridian', () => {
    const pts = [{ id: 'l', lat: 51.5, lng: -0.1 }, { id: 'n', lat: 40.7, lng: -74 }, { id: 't', lat: 35.7, lng: 139.7 }, { id: 'f', lat: -17.7, lng: -179 }]
    expect(geoFilter(pts, { north: 60, south: 30, west: -10, east: 10 }).map((p) => p.id)).toEqual(['l'])
    expect(geoFilter(pts, { north: 60, south: -30, west: 170, east: -170 }).map((p) => p.id)).toEqual(['f'])
    expect(inBounds({ lat: 0, lng: 0 }, { north: 1, south: -1, west: -1, east: 1 })).toBe(true)
  })
  it('projects to web-mercator pixels and back', () => {
    const p = { lat: 51.5074, lng: -0.1278 }
    const px = project(p, 10)
    const back = unproject(px.x, px.y, 10)
    expect(back.lat).toBeCloseTo(p.lat, 6)
    expect(back.lng).toBeCloseTo(p.lng, 6)
    expect(project({ lat: 0, lng: 0 }, 0)).toEqual({ x: 128, y: 128 })
    const b = boundsOf({ lat: 0, lng: 0 }, 2, 512, 512)
    expect(b.west).toBeLessThan(0)
    expect(b.east).toBeGreaterThan(0)
  })
  it('fits the view to the data and clusters by pixel distance', () => {
    const pts = [{ id: 'a', lat: 51.5, lng: -0.12, source: 'coords' as const }, { id: 'b', lat: 51.51, lng: -0.13, source: 'coords' as const }, { id: 'c', lat: 35.68, lng: 139.65, source: 'coords' as const }]
    const v = fitView(pts, 800, 500)
    expect(v.zoom).toBeLessThanOrEqual(3)
    expect(fitView([pts[0]], 800, 500).zoom).toBe(15)
    expect(fitView([], 800, 500).zoom).toBe(1)
    const low = clusterPoints(pts, 3)
    expect(low.map((c) => c.ids.length).sort()).toEqual([1, 2])
    expect(clusterPoints(pts, 16)).toHaveLength(3)
  })
})

describe('Team', () => {
  const now = day('2026-11-15')
  const records = [
    rec({ title: 'A', assignee: 'u1', status: 'todo', due: '2026-11-20' }),
    rec({ title: 'B', assignee: 'u1', status: 'doing', due: '2026-11-10' }),
    rec({ title: 'C', assignee: 'u1', status: 'done', due: '2026-11-01' }),
    rec({ title: 'D', status: 'todo' }),
  ]
  const t = buildTeam(module, records, users, { assigneeFieldId: 'assignee', dueFieldId: 'due', now }, ctxFor(records))
  it('counts total, open, done and overdue per member and lists open items by due date', () => {
    const ada = t.members.find((m) => m.key === 'u1')!
    expect([ada.total, ada.open, ada.done, ada.overdue]).toEqual([3, 2, 1, 1])
    expect(ada.openRecords.map((r) => r.data.title)).toEqual(['B', 'A'])
  })
  it('shows people without work and an Unassigned bucket last', () => {
    expect(t.members.map((m) => m.label)).toEqual(['Ada Lovelace', 'Grace Hopper', 'Unassigned'])
    expect(t.members[1]).toMatchObject({ total: 0, open: 0 })
    expect(t.members[2]).toMatchObject({ total: 1, open: 1 })
  })
  it('has no members without an assignee field and detects done records', () => {
    const bare = { ...module, fields: module.fields.filter((x) => x.id !== 'assignee') } as Module
    expect(buildTeam(bare, records, users, {}, ctxFor(records)).members).toEqual([])
    expect(assigneeField(bare)).toBeUndefined()
    expect(isDone(module, records[2])).toBe(true)
    expect(isDone(module, records[0])).toBe(false)
  })
})

describe('Activity feed', () => {
  const act = (id: string, action: string, timestamp: string, extra: Partial<Activity> = {}): Activity => ({ id, workspaceId: 'w1', action, entity: 'record', moduleId: 'm1', description: `${action} ${id}`, timestamp, ...extra })
  const all = [
    act('1', 'record_created', '2026-11-15T10:00:00.000Z'),
    act('2', 'record_updated', '2026-11-15T11:00:00.000Z', { description: 'Updated Status on "Launch"' }),
    act('3', 'record_deleted', '2026-11-14T09:00:00.000Z'),
    act('4', 'record_created', '2026-11-12T09:00:00.000Z', { moduleId: 'other' }),
    act('5', 'field_added', '2026-11-15T12:00:00.000Z', { entity: 'field' }),
  ]
  it('keeps only this module\'s record events, newest first', () => {
    expect(moduleActivity(all, 'm1').map((a) => a.id)).toEqual(['2', '1', '3'])
  })
  it('filters by kind and text', () => {
    expect(moduleActivity(all, 'm1', { kind: 'deleted' }).map((a) => a.id)).toEqual(['3'])
    expect(moduleActivity(all, 'm1', { kind: 'all', query: 'launch' }).map((a) => a.id)).toEqual(['2'])
    expect(activityKind({ action: 'record_purged' })).toBe('deleted')
    expect(activityKind({ action: 'record_restored' })).toBe('other')
  })
  it('groups by day with Today / Yesterday labels', () => {
    const days = groupByDay(moduleActivity(all, 'm1'), new Date('2026-11-15T15:00:00.000Z'))
    expect(days.map((d) => [d.label, d.items.length])).toEqual([['Today', 2], ['Yesterday', 1]])
  })
})

describe('Dashboard model', () => {
  const now = new Date('2026-11-15T12:00:00')
  const records = [
    rec({ title: 'A', status: 'todo', due: '2026-11-01', est: 5 }, { createdAt: '2026-11-14T10:00:00', updatedAt: '2026-11-14T10:00:00' }),
    rec({ title: 'B', status: 'done', due: '2026-11-01', est: 15 }, { createdAt: '2026-10-20T10:00:00', updatedAt: '2026-10-21T10:00:00' }),
    rec({ title: 'C', status: 'doing', due: '2026-12-01' }, { createdAt: '2026-11-15T08:00:00', updatedAt: '2026-11-15T08:00:00' }),
  ]
  const d = buildDashboard(module, records, ctxFor(records), now)
  it('totals created, edited, overdue and completion', () => {
    expect(d.total).toBe(3)
    expect(d.createdLast7).toBe(2)
    expect(d.createdLast30).toBe(3)
    expect(d.updatedLast7).toBe(2)
    expect(d.overdue).toBe(1)
    expect(d.completion).toBe(33)
  })
  it('builds a 30-day series and breakdowns by choice and person fields', () => {
    expect(d.series).toHaveLength(30)
    expect(d.series.at(-1)).toMatchObject({ day: '2026-11-15', value: 1 })
    expect(d.series.reduce((a, s) => a + s.value, 0)).toBe(3)
    expect(d.breakdowns[0].field.id).toBe('status')
    expect(d.breakdowns[0].slices.map((s) => [s.label, s.value])).toEqual([['To Do', 1], ['In Progress', 1], ['Done', 1]])
  })
  it('summarises the first number field', () => {
    expect(d.numeric).toMatchObject({ sum: 20, avg: 10, max: 15, count: 2 })
  })
  it('is empty-safe', () => {
    const e = buildDashboard(module, [], ctxFor([]), now)
    expect(e).toMatchObject({ total: 0, overdue: 0, completion: null })
  })
})

describe('new view defaults', () => {
  it('seed each new view type with sensible fields from the module', () => {
    const lanes = newView('w1', module, 'Timeline', 'lanes')
    expect(lanes.config).toMatchObject({ dateFieldId: 'start', endDateFieldId: 'due', groupBy: 'status' })
    const workload = newView('w1', module, 'Workload', 'workload')
    expect(workload.config).toMatchObject({ assigneeFieldId: 'assignee', dateFieldId: 'start', workloadBucket: 'week' })
    expect(newView('w1', module, 'Team', 'team').config.assigneeFieldId).toBe('assignee')
    expect(newView('w1', module, 'Mind Map', 'mindmap').config.groupBy).toBe('status')
  })
})
