import { renderToString } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'
import type { CrmRecord, Field, Module, ViewConfig, ViewType } from '#/types'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { makeCtx } from '#/utils/records'
import { activityKind, buildTeam, buildDashboard, moduleActivity } from '#/services/viewData'
import { useActivityStore } from '#/stores/activityStore'
import { VIEW_TYPES } from '#/components/records/RecordsView'
import { ListView, CardView, GalleryView } from '#/components/records/SimpleViews'
import { KanbanView } from '#/components/records/KanbanView'
import { LanesView } from '#/components/records/LanesView'
import { WorkloadView } from '#/components/records/WorkloadView'
import { MindMapView } from '#/components/records/MindMapView'
import { MapView } from '#/components/records/MapView'
import { DashboardView } from '#/components/records/DashboardView'
import { ActivityView } from '#/components/records/ActivityView'
import { TeamView } from '#/components/records/TeamView'
import { TimelineView } from '#/components/records/TimelineView'
import { CalendarView } from '#/components/records/CalendarView'
import { newView } from '#/services/defaults'
import { resetWorld, WS } from './helpers'
import type { ViewProps } from '#/components/records/viewTypes'

const f = (id: string, type: Field['type'], extra: Partial<Field> = {}): Field => ({ id, name: id, label: extra.label ?? id[0].toUpperCase() + id.slice(1), type, width: 'half', order: 0, ...extra }) as Field
const STATUS = [{ id: 'todo', label: 'To Do' }, { id: 'doing', label: 'In Progress' }, { id: 'done', label: 'Done' }]

const full: Module = {
  id: 'mod_full', workspaceId: WS, name: 'Projects', color: '#5b4de0', icon: 'Briefcase', order: 0, createdAt: '', updatedAt: '', titleFieldId: 'title',
  fields: [f('title', 'shortText', { label: 'Name' }), f('status', 'dropdown', { label: 'Status', options: STATUS }), f('owner', 'user', { label: 'Owner' }), f('start', 'date', { label: 'Start' }), f('due', 'date', { label: 'Due' }), f('city', 'address', { label: 'Address' })],
} as unknown as Module
const bare: Module = { ...full, id: 'mod_bare', name: 'Notes', fields: [f('title', 'shortText')] } as unknown as Module

const rec = (id: string, moduleId: string, data: Record<string, unknown>): CrmRecord => ({ id, workspaceId: WS, moduleId, data, createdAt: '2026-11-10T09:00:00.000Z', updatedAt: '2026-11-10T09:00:00.000Z' }) as CrmRecord

function propsFor(module: Module, records: CrmRecord[], type: ViewType, config: Partial<ViewConfig> = {}): ViewProps {
  const v = newView(WS, module, 'v', type, config)
  const { users } = { users: [{ id: 'usr_owner', name: 'Owner', email: 'o@x.com', roleId: 'role_owner', color: '#000', createdAt: '' }] }
  return {
    module, records, config: v.config, ctx: makeCtx([module], records, users), fields: module.fields, selected: new Set(), onSelect: () => undefined, onOpen: () => undefined,
    onConfig: () => undefined, canEdit: true, canCreate: true, onUpdateRecord: () => undefined, onAdd: () => undefined, onDelete: () => undefined, search: '',
  }
}

const data = [
  rec('a', full.id, { title: 'Launch site', status: 'todo', owner: 'usr_owner', start: '2026-11-09', due: '2026-11-13', city: { city: 'Leeds', country: 'UK' } }),
  rec('b', full.id, { title: 'Write docs', status: 'doing', owner: 'usr_owner', start: '2026-11-10', due: '2026-11-11', city: { city: 'Paris', country: 'France' } }),
  rec('c', full.id, { title: 'Ship v2', status: 'done', start: '2026-11-02', due: '2026-11-05', city: { city: 'Dubai' } }),
]

beforeEach(() => {
  resetWorld()
  useModuleStore.getState().setAll([full, bare])
  useRecordStore.getState().setAll(data)
})

describe('every view renders the same records', () => {
  const cases: [string, (p: ViewProps) => React.ReactElement, ViewType][] = [
    ['List', (p) => <ListView {...p} />, 'list'],
    ['Cards', (p) => <CardView {...p} />, 'card'],
    ['Gallery', (p) => <GalleryView {...p} />, 'gallery'],
    ['Board', (p) => <KanbanView {...p} />, 'kanban'],
    ['Timeline', (p) => <LanesView {...p} />, 'lanes'],
    ['Mind Map', (p) => <MindMapView {...p} />, 'mindmap'],
  ]
  for (const [name, render, type] of cases) {
    it(`${name} shows each record title`, () => {
      const html = renderToString(render(propsFor(full, data, type)))
      for (const t of ['Launch site', 'Write docs', 'Ship v2']) expect(html, `${name}: ${t}`).toContain(t)
    })
  }
  it('Map plots records placed by their address and lists them', () => {
    const html = renderToString(<MapView {...propsFor(full, data, 'map')} />)
    expect(html).toMatch(/3(<!-- -->)? on the map/)
    expect(html).toContain('Address')
    expect(html).toContain('tile.openstreetmap.org')
  })
  it('Workload, Team and Dashboard draw their data', () => {
    expect(renderToString(<WorkloadView {...propsFor(full, data, 'workload')} />)).toContain('Owner')
    const team = renderToString(<TeamView {...propsFor(full, data, 'team')} />)
    expect(team).toContain('Owner')
    expect(team).toContain('Unassigned')
    expect(renderToString(<DashboardView {...propsFor(full, data, 'dashboard')} />)).toContain('Created in the last 30 days')
  })
  it('Activity is fed by the edits made in any other view', () => {
    useRecordStore.getState().update('a', { status: 'doing' }, { validate: false })
    useRecordStore.getState().softDelete(['c'])
    const feed = moduleActivity(useActivityStore.getState().activities, full.id)
    expect(feed.map((a) => activityKind(a))).toEqual(expect.arrayContaining(['updated', 'deleted']))
    expect(feed.some((a) => a.description === 'Updated Status on "Launch site"')).toBe(true)
    // (server rendering reads a store's initial state, so the feed itself is checked above and the empty state below)
    expect(renderToString(<ActivityView {...propsFor(full, data, 'activity')} />)).toContain('No activity yet')
  })
  it('Calendar and Gantt still render', () => {
    expect(renderToString(<CalendarView {...propsFor(full, data, 'calendar')} />)).toContain('2026')
    expect(renderToString(<TimelineView {...propsFor(full, data, 'timeline')} />)).toContain('Launch site')
  })
})

describe('an edit in one view shows up in the others', () => {
  it('moving a card to another status changes the team and dashboard numbers', () => {
    const before = useRecordStore.getState().records.filter((r) => r.moduleId === full.id)
    const users = [{ id: 'usr_owner', name: 'Owner', email: 'o@x.com', roleId: 'role_owner', color: '#000', createdAt: '' }]
    const ada0 = buildTeam(full, before, users, { assigneeFieldId: 'owner' }, makeCtx([full], before, users)).members.find((m) => m.key === 'usr_owner')!
    expect([ada0.open, ada0.done]).toEqual([2, 0])
    useRecordStore.getState().update('a', { status: 'done' }, { validate: false })
    const after = useRecordStore.getState().records.filter((r) => r.moduleId === full.id)
    const ctx = makeCtx([full], after, users)
    const ada1 = buildTeam(full, after, users, { assigneeFieldId: 'owner' }, ctx).members.find((m) => m.key === 'usr_owner')!
    expect([ada1.open, ada1.done]).toEqual([1, 1])
    expect(buildDashboard(full, after, ctx).completion).toBe(67)
    const board = renderToString(<KanbanView {...propsFor(full, after, 'kanban')} />)
    expect(board.indexOf('Launch site')).toBeGreaterThan(board.indexOf('Done'))
  })
  it('soft-deleting a record removes it from every view\'s data', () => {
    useRecordStore.getState().softDelete(['b'])
    const live = useRecordStore.getState().records.filter((r) => r.moduleId === full.id && !r.deletedAt)
    expect(live.map((r) => r.id)).toEqual(['a', 'c'])
    expect(renderToString(<ListView {...propsFor(full, live, 'list')} />)).not.toContain('Write docs')
  })
})

describe('views whose module lacks a field show a useful empty state', () => {
  const html = (el: React.ReactElement) => renderToString(el)
  it('Timeline, Workload, Gantt and Calendar ask for a date field', () => {
    const p = (t: ViewType) => propsFor(bare, [rec('n1', bare.id, { title: 'x' })], t)
    expect(html(<LanesView {...p('lanes')} />)).toContain('needs a date field')
    expect(html(<WorkloadView {...p('workload')} />)).toContain('needs a date field')
    expect(html(<TimelineView {...p('timeline')} />)).toContain('needs a date field')
    expect(html(<CalendarView {...p('calendar')} />)).toContain('needs a date field')
  })
  it('Map asks for a location field, Team for an assignee', () => {
    const p = (t: ViewType) => propsFor(bare, [rec('n1', bare.id, { title: 'x' })], t)
    expect(html(<MapView {...p('map')} />)).toContain('Map needs a location field')
    expect(html(<TeamView {...p('team')} />)).toContain('Team needs an assignee field')
  })
  it('Map explains what to fill in when no record has a location', () => {
    const out = html(<MapView {...propsFor(full, [rec('z', full.id, { title: 'Nowhere' })], 'map')} />)
    expect(out).toContain('No records with a location yet')
    expect(out).toContain('Address')
  })
  it('Dashboard, Mind Map and Activity have empty states too', () => {
    const none = propsFor(full, [], 'dashboard')
    expect(html(<DashboardView {...none} />)).toContain('No data to chart')
    expect(html(<MindMapView {...none} />)).toContain('Nothing to map yet')
    expect(html(<ActivityView {...none} />)).toContain('No activity yet')
  })
})

describe('the + View menu', () => {
  it('offers every view type', () => {
    const ids = VIEW_TYPES.map((v) => v.id)
    for (const t of ['list', 'kanban', 'calendar', 'timeline', 'table', 'lanes', 'workload', 'mindmap', 'map', 'gallery', 'dashboard', 'activity', 'team'] as ViewType[]) expect(ids).toContain(t)
    expect(new Set(ids).size).toBe(ids.length)
    expect(VIEW_TYPES.map((v) => v.label)).toEqual(expect.arrayContaining(['List', 'Board', 'Calendar', 'Gantt', 'Table', 'Timeline', 'Workload', 'Mind Map', 'Map', 'Gallery', 'Dashboard', 'Activity', 'Team']))
  })
})
