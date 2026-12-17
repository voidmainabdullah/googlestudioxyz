import { useMemo, useState } from 'react'
import { addDays, differenceInCalendarDays, eachDayOfInterval, format, startOfDay } from 'date-fns'
import { Plus } from 'lucide-react'
import { recordTitle } from '#/utils/records'
import { buildLanes, dateFieldsOf } from '#/services/viewData'
import { EmptyState, Segmented } from '#/components/ui/misc'
import { cn } from '#/utils/id'
import { NeedField, Pager, RowDelete, usePaged } from './ViewShared'
import { statusTone, TONE_DOT } from './boardStatus'
import type { ViewProps } from './viewTypes'

type Zoom = 'day' | 'week' | 'month'
const PX: Record<Zoom, number> = { day: 30, week: 14, month: 5 }
const LABEL_W = 176
const ROW_H = 30

/** Timeline: records as date-range bars on swim lanes (one lane per status / assignee / any choice field). */
export function LanesView(props: ViewProps) {
  const { module, records, config, ctx, onOpen, onAdd, canCreate, onDelete } = props
  const [zoom, setZoom] = useState<Zoom>('day')
  const px = PX[zoom]
  const dates = dateFieldsOf(module)
  const model = useMemo(() => buildLanes(module, records, { laneFieldId: config.groupBy, startFieldId: config.dateFieldId, endFieldId: config.endDateFieldId }, ctx), [module, records, config.groupBy, config.dateFieldId, config.endDateFieldId, ctx])
  const [page, setPage] = usePaged(model.lanes, 10)
  const laneField = module.fields.find((f) => f.id === config.groupBy) ?? module.fields.find((f) => f.id === model.lanes[0]?.key)

  if (!dates.length) return <NeedField props={props} icon="Rows3" title="Timeline needs a date field" description="Bars run from a start date to an end date, one lane per status or assignee." type="date" label="Start date" configKey="dateFieldId" />
  if (!model.lanes.length) return <EmptyState icon="Rows3" title="Nothing to show" description="Add records with a start date to see them on the timeline." />
  if (!model.min || !model.max) {
    return (
      <div className="space-y-3">
        <EmptyState icon="Rows3" title="No scheduled records" description="None of these records has a start date yet. Open one and set its date, or pick another date field in Customize → View settings." />
        <Unscheduled props={props} items={model.lanes.flatMap((l) => l.unscheduled)} />
      </div>
    )
  }
  const first = addDays(model.min, -2)
  const days = eachDayOfInterval({ start: first, end: addDays(model.max, 10) })
  const today = startOfDay(new Date())
  const todayX = differenceInCalendarDays(today, first) * px
  const width = days.length * px

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-muted">
        <span>{model.scheduled} scheduled{model.unscheduled ? ` · ${model.unscheduled} without a date` : ''} · lanes by {laneField?.label ?? 'status'}</span>
        <Segmented<Zoom> value={zoom} onChange={setZoom} options={[{ id: 'day', label: 'Day' }, { id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }]} />
      </div>
      <div className="rounded-xl border border-line bg-surface">
        <div className="scroll-thin overflow-x-auto">
          <div style={{ width: width + LABEL_W }}>
            <div className="sticky top-0 z-20 flex border-b border-line bg-subtle text-[10px] text-muted">
              <div className="sticky left-0 z-20 shrink-0 border-r border-line bg-subtle px-3 py-2 text-xs font-semibold" style={{ width: LABEL_W }}>{laneField?.label ?? 'Lane'}</div>
              <div className="relative flex" style={{ width }}>
                {days.map((d) => {
                  const mark = zoom === 'day' ? true : zoom === 'week' ? d.getDay() === 1 : d.getDate() === 1
                  return (
                    <div key={d.getTime()} style={{ width: px }} className={cn('shrink-0 overflow-visible border-r border-line/40 py-1 whitespace-nowrap', d.getDay() === 0 || d.getDay() === 6 ? 'bg-line/20' : '')}>
                      {mark && <div className={cn('pl-0.5', d.getTime() === today.getTime() && 'font-semibold text-link')}>{zoom === 'day' ? format(d, 'd') : format(d, zoom === 'week' ? 'MMM d' : 'MMM yy')}</div>}
                      {zoom === 'day' && (d.getDate() === 1 || d.getTime() === first.getTime()) && <div className="pl-0.5 font-semibold">{format(d, 'MMM')}</div>}
                    </div>
                  )
                })}
              </div>
            </div>
            {page.items.map((lane) => {
              const tone = statusTone(lane.label)
              const height = Math.max(lane.rows, 1) * ROW_H + 10
              const addable = canCreate && laneField && lane.key !== '__none' && laneField.type !== 'user'
              return (
                <section key={lane.key} aria-label={`Lane ${lane.label}`} className="flex border-b border-line/70 last:border-b-0">
                  <div className="sticky left-0 z-10 flex shrink-0 items-start gap-1.5 border-r border-line bg-surface px-3 py-2" style={{ width: LABEL_W }}>
                    <span className={cn('mt-1 size-2 shrink-0 rounded-full', tone && TONE_DOT[tone])} style={tone ? undefined : { background: lane.color ?? 'var(--muted-2)' }} />
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{lane.label}</span>
                    <span className="text-xs text-muted">{lane.items.length + lane.unscheduled.length}</span>
                    {addable && <button type="button" aria-label={`Add to ${lane.label}`} onClick={() => onAdd({ [laneField.id]: lane.key })} className="rounded p-0.5 text-muted hover:bg-subtle hover:text-fg focus-visible:outline-2 focus-visible:outline-primary"><Plus size={13} /></button>}
                  </div>
                  <div className="relative" style={{ width, height }}>
                    {todayX >= 0 && <div className="pointer-events-none absolute top-0 bottom-0 w-px bg-primary/60" style={{ left: todayX + px / 2 }} />}
                    {lane.items.map(({ record, start, end, row }) => {
                      const left = differenceInCalendarDays(start, first) * px
                      const w = Math.max((differenceInCalendarDays(end, start) + 1) * px - 2, 14)
                      const title = recordTitle(module, record, ctx)
                      return (
                        <div key={record.id} className="group/row absolute flex items-center" style={{ left, top: 5 + row * ROW_H, width: w, height: ROW_H - 6 }}>
                          <button
                            type="button"
                            onClick={() => onOpen(record.id)}
                            title={`${title} · ${format(start, 'MMM d')}${end > start ? ` – ${format(end, 'MMM d')}` : ''}`}
                            className="h-full min-w-0 flex-1 truncate rounded-md px-2 text-left text-[11px] font-medium text-white shadow-sm hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
                            style={{ background: lane.color ?? module.color ?? 'var(--primary)' }}
                          >
                            {title}
                          </button>
                          {w > 120 && <span className="absolute right-1"><RowDelete id={record.id} onDelete={onDelete} /></span>}
                        </div>
                      )
                    })}
                  </div>
                </section>
              )
            })}
          </div>
        </div>
      </div>
      <Pager page={page} onPage={setPage} label="lanes" />
      <Unscheduled props={props} items={model.lanes.flatMap((l) => l.unscheduled)} />
    </div>
  )
}

function Unscheduled({ props, items }: { props: ViewProps; items: { id: string }[] }) {
  const { module, ctx, onOpen, records } = props
  const [open, setOpen] = useState(false)
  if (!items.length) return null
  const list = records.filter((r) => items.some((i) => i.id === r.id))
  return (
    <div className="rounded-xl border border-line bg-surface p-3">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="text-xs font-semibold text-muted hover:text-fg">Unscheduled ({list.length}) {open ? '▾' : '▸'}</button>
      {open && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {list.slice(0, 60).map((r) => <button key={r.id} type="button" onClick={() => onOpen(r.id)} className="rounded-md bg-subtle px-2 py-1 text-xs hover:bg-line">{recordTitle(module, r, ctx)}</button>)}
        </div>
      )}
    </div>
  )
}
