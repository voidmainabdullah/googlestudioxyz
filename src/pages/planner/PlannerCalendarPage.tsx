import { useCallback, useMemo, useState } from 'react'
import { useTaskParam } from '#/planner/useTaskParam'
import { addMinutes, startOfDay } from 'date-fns'
import { CalendarClock, CheckSquare, Plus, Video } from 'lucide-react'
import { useCtx, useModules, useRecords } from '#/hooks/useData'
import { useUiStore } from '#/stores/uiStore'
import { confirmDialog } from '#/utils/toast'
import { recordTitle, safeDate, valueOf } from '#/utils/records'
import { cn } from '#/utils/id'
import { Page } from '#/components/layout/Page'
import { PageHeader } from '#/components/ui/misc'
import { Button } from '#/components/ui/Button'
import { Menu } from '#/components/ui/Menu'
import { Icon } from '#/components/ui/Icon'
import { TaskDialog } from '#/components/planner/TaskDialog'
import { EventCalendar, type MoveTarget } from '#/components/planner/calendar/EventCalendar'
import { viewRange, type CalView } from '#/components/planner/calendar/calendarLib'
import { usePlanner, updateItem } from '#/planner/usePlanner'
import { isDone, itemEvents, movePatch, toWall, toYmd, type CalEvent, type ItemPatch, type PlannerKind } from '#/planner/model'

const VIEW_KEY = 'planner:calendar:view'
const KINDS: { id: PlannerKind; label: string }[] = [
  { id: 'task', label: 'Tasks' },
  { id: 'event', label: 'Events' },
  { id: 'meeting', label: 'Meetings' },
]

function initialView(): CalView {
  if (typeof window === 'undefined') return 'month'
  const v = window.localStorage.getItem(VIEW_KEY)
  return v === 'week' || v === 'day' || v === 'days' || v === 'agenda' || v === 'month' ? v : 'month'
}

/** The calendar of the shared planner (tasks, events, meetings), with other modules' dated records overlaid read-only. */
export function PlannerCalendarPage() {
  const { module, items, statusOptions } = usePlanner()
  const modules = useModules({ includeSystem: true })
  const records = useRecords()
  const ctx = useCtx()
  const showRecord = useUiStore((s) => s.showRecord)
  const [view, setView] = useState<CalView>(initialView)
  const [date, setDate] = useState(() => new Date())
  const [hiddenKinds, setHiddenKinds] = useState<Set<PlannerKind>>(new Set())
  const [hideDone, setHideDone] = useState(false)
  const [overlayOff, setOverlayOff] = useState<Set<string>>(new Set())
  const [dialog, setDialog] = useState<{ itemId?: string; defaults?: ItemPatch } | null>(null)

  useTaskParam((id) => setDialog({ itemId: id }))
  const changeView = (v: CalView) => {
    setView(v)
    window.localStorage.setItem(VIEW_KEY, v)
  }

  const range = useMemo(() => viewRange(view, date), [view, date])
  const overlaySources = useMemo(
    () => modules.filter((m) => m.id !== module?.id).map((m) => ({ m, f: m.fields.find((f) => f.type === 'date' || f.type === 'datetime') })).filter((s): s is { m: typeof s.m; f: NonNullable<typeof s.f> } => !!s.f),
    [modules, module?.id],
  )

  const events = useMemo(() => {
    const own = items.flatMap((it) => {
      if (hiddenKinds.has(it.kind)) return []
      const done = isDone(it, statusOptions)
      if (hideDone && done) return []
      return itemEvents(it, done, range.start, range.end).map((e) => ({ ...e, subtitle: it.meeting.joinUrl || it.joinUrl ? 'Video' : undefined }))
    })
    const overlay: CalEvent[] = overlaySources.filter((s) => !overlayOff.has(s.m.id)).flatMap(({ m, f }) =>
      records.filter((r) => r.moduleId === m.id && !r.archived).flatMap((r) => {
        const d = safeDate(valueOf(m, r, f, ctx))
        if (!d) return []
        const allDay = f.type === 'date'
        const start = allDay ? startOfDay(d) : d
        const end = allDay ? new Date(start.getTime() + 86400000) : addMinutes(d, 30)
        if (start >= range.end || end <= range.start) return []
        return [{ key: `rec:${r.id}`, recordId: r.id, moduleId: m.id, title: recordTitle(m, r, ctx), start, end, allDay, color: m.color, kind: 'record' as const, done: false, recurring: false, readOnly: true, subtitle: m.name }]
      }),
    )
    return [...own, ...overlay]
  }, [items, hiddenKinds, hideDone, statusOptions, range, overlaySources, overlayOff, records, ctx])

  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])

  const onEventClick = useCallback((ev: CalEvent) => {
    if (ev.readOnly && ev.moduleId) showRecord(ev.moduleId, ev.recordId)
    else setDialog({ itemId: ev.recordId })
  }, [showRecord])

  const onEventMove = useCallback(async (ev: CalEvent, to: MoveTarget) => {
    const item = byId.get(ev.recordId)
    if (!item || ev.readOnly) return
    if (ev.recurring && !(await confirmDialog({ title: 'Move the whole series?', message: `“${item.title}” repeats. Moving this occurrence moves every occurrence by the same amount.`, confirmLabel: 'Move series' }))) return
    updateItem(item.id, movePatch(item, ev, to))
  }, [byId])

  const newAt = (kind: PlannerKind, start: Date, end?: Date, allDay = false) => {
    if (kind === 'task') setDialog({ defaults: allDay ? { kind, due: toYmd(start) } : { kind, due: toYmd(start), startAt: toWall(start), endAt: toWall(end ?? addMinutes(start, 30)) } })
    else setDialog({ defaults: { kind, allDay, startAt: toWall(allDay ? startOfDay(start) : start), endAt: toWall(allDay ? addMinutes(startOfDay(start), 23 * 60 + 59) : end ?? addMinutes(start, kind === 'meeting' ? 30 : 60)) } })
  }
  const nextHour = () => { const d = new Date(); d.setMinutes(0, 0, 0); return addMinutes(d, 60) }

  const toggle = <T,>(set: Set<T>, v: T) => { const n = new Set(set); if (n.has(v)) n.delete(v); else n.add(v); return n }

  return (
    <Page title="Calendar" wide>
      <PageHeader title="Calendar" icon="CalendarDays" description="Tasks, events and meetings share one source with the task list and the board. Drag to reschedule, drag across hours to block time, click a day to add."
        actions={
          <Menu label="New" width={200} items={[
            { label: 'Task', icon: 'CheckSquare', onClick: () => newAt('task', date, undefined, true) },
            { label: 'Event', icon: 'CalendarClock', onClick: () => newAt('event', nextHour()) },
            { label: 'Meeting', icon: 'Video', onClick: () => newAt('meeting', nextHour()) },
          ]} trigger={({ toggle: t, ref }) => <Button ref={ref} variant="primary" onClick={t}><Plus size={14} />New</Button>} />
        } />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {KINDS.map((k) => {
          const KIcon = k.id === 'task' ? CheckSquare : k.id === 'event' ? CalendarClock : Video
          return (
            <button key={k.id} type="button" aria-pressed={!hiddenKinds.has(k.id)} onClick={() => setHiddenKinds((s) => toggle(s, k.id))} className={cn('flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition', hiddenKinds.has(k.id) ? 'border-line text-muted line-through' : 'border-line-strong bg-subtle text-fg')}>
              <KIcon size={12} />{k.label}
            </button>
          )
        })}
        <button type="button" aria-pressed={hideDone} onClick={() => setHideDone((v) => !v)} className={cn('rounded-full border px-2.5 py-1 text-xs font-medium transition', hideDone ? 'border-line-strong bg-subtle text-fg' : 'border-line text-muted')}>Hide done</button>
        {overlaySources.length > 0 && <span className="mx-1 h-4 w-px bg-line" aria-hidden />}
        {overlaySources.map(({ m, f }) => (
          <button key={m.id} type="button" aria-pressed={!overlayOff.has(m.id)} onClick={() => setOverlayOff((o) => toggle(o, m.id))} title={`Using “${f.label}” (opens in ${m.name})`} className={cn('flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition', overlayOff.has(m.id) ? 'border-line text-muted line-through' : 'border-line-strong bg-subtle text-fg')}>
            <Icon name={m.icon} size={12} />{m.name}
          </button>
        ))}
      </div>
      <EventCalendar
        events={events}
        view={view}
        onViewChange={changeView}
        date={date}
        onDateChange={setDate}
        onEventClick={onEventClick}
        onEventMove={module ? onEventMove : undefined}
        onSlotClick={module ? (start, allDay) => newAt(allDay ? 'task' : 'event', start, undefined, allDay) : undefined}
        onSelectSlot={module ? (start, end) => newAt('event', start, end) : undefined}
      />
      {dialog && <TaskDialog open onClose={() => setDialog(null)} itemId={dialog.itemId} defaults={dialog.defaults} breadcrumbs={['Calendar']} />}
    </Page>
  )
}
