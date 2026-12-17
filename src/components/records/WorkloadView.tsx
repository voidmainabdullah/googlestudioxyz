import { useMemo, useState } from 'react'
import { addDays, format, startOfDay } from 'date-fns'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { recordTitle } from '#/utils/records'
import { assigneeField, buildWorkload, dateFieldsOf, loadLevel, type LoadLevel, type WorkloadBucket, type WorkloadRow } from '#/services/viewData'
import { Avatar, EmptyState, Segmented } from '#/components/ui/misc'
import { Button } from '#/components/ui/Button'
import { cn } from '#/utils/id'
import { NeedField } from './ViewShared'
import type { ViewProps } from './viewTypes'

const BAR: Record<LoadLevel, string> = { free: 'bg-line', ok: 'bg-st-done', full: 'bg-warning', over: 'bg-danger' }
const LEVEL_TEXT: Record<LoadLevel, string> = { free: 'Free', ok: 'Available', full: 'Near capacity', over: 'Over capacity' }

/** Workload: one row per person, one column per day / week, a bar per cell showing load against capacity. */
export function WorkloadView(props: ViewProps) {
  const { module, records, config, ctx, onOpen } = props
  const bucket = config.workloadBucket ?? 'week'
  const [from, setFrom] = useState(() => startOfDay(new Date()))
  const [picked, setPicked] = useState<{ row: string; index: number } | null>(null)
  const person = assigneeField(module, config.assigneeFieldId)

  const model = useMemo(
    () => buildWorkload(module, records, { assigneeFieldId: config.assigneeFieldId, startFieldId: config.dateFieldId, endFieldId: config.endDateFieldId, estimateFieldId: config.estimateFieldId, bucket, capacity: config.capacity, from }, ctx),
    [module, records, config.assigneeFieldId, config.dateFieldId, config.endDateFieldId, config.estimateFieldId, config.capacity, bucket, from, ctx],
  )

  if (!dateFieldsOf(module).length) return <NeedField props={props} icon="BarChart3" title="Workload needs a date field" description="Work is spread across the days between each record's start and end (or due) date." type="date" label="Due date" configKey="dateFieldId" />
  if (!person) return <NeedField props={props} icon="BarChart3" title="Workload needs an assignee" description="Add a Person field so work can be shown per person." type="user" label="Assignee" configKey="assigneeFieldId" />
  if (!records.length) return <EmptyState icon="BarChart3" title="No records to plan" description="Add records with a date and an assignee to see who has capacity." />

  const shift = (n: number) => { setFrom((d) => addDays(d, n * (bucket === 'week' ? 28 : 7))); setPicked(null) }
  const unit = model.unit === 'h' ? 'h' : ''
  const sel = picked ? model.rows.find((r) => r.key === picked.row) : undefined
  const selBucket = sel && picked ? sel.buckets[picked.index] : undefined
  const per = bucket === 'week' ? 'week' : 'day'

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[13px] text-muted">
          Capacity <strong className="text-fg">{fmt(model.capacity)}{model.unit === 'h' ? 'h' : ' records'}</strong> per person per {per}
          {model.unit === 'records' && ' · counting records (add a number field called Estimate to plan by hours)'}
        </div>
        <div className="flex items-center gap-2">
          <Segmented<'day' | 'week'> value={bucket} onChange={(b) => { props.onConfig({ workloadBucket: b }); setPicked(null) }} options={[{ id: 'day', label: 'Day' }, { id: 'week', label: 'Week' }]} />
          <button type="button" aria-label="Earlier" onClick={() => shift(-1)} className="rounded-lg p-1.5 hover:bg-subtle focus-visible:outline-2 focus-visible:outline-primary"><ChevronLeft size={16} /></button>
          <Button size="xs" onClick={() => { setFrom(startOfDay(new Date())); setPicked(null) }}>Today</Button>
          <button type="button" aria-label="Later" onClick={() => shift(1)} className="rounded-lg p-1.5 hover:bg-subtle focus-visible:outline-2 focus-visible:outline-primary"><ChevronRight size={16} /></button>
        </div>
      </div>

      <div className="scroll-thin overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full border-collapse text-[13px]" style={{ minWidth: 180 + model.buckets.length * 64 }}>
          <thead>
            <tr className="border-b border-line bg-subtle/60 text-[11px] text-muted">
              <th scope="col" className="sticky left-0 z-10 w-44 bg-subtle px-3 py-2 text-left font-semibold">Person</th>
              {model.buckets.map((b) => (
                <th key={b.getTime()} scope="col" className={cn('px-1 py-2 text-center font-medium', startOfDay(new Date()).getTime() === b.getTime() && 'text-link')}>
                  <div>{bucket === 'week' ? format(b, 'MMM d') : format(b, 'EEE')}</div>
                  {bucket === 'day' && <div className="text-[10px] opacity-70">{format(b, 'd MMM')}</div>}
                </th>
              ))}
              <th scope="col" className="w-16 px-2 py-2 text-right font-semibold">Total</th>
            </tr>
          </thead>
          <tbody>
            {model.rows.map((row) => (
              <tr key={row.key} className="border-b border-line/70 last:border-b-0">
                <th scope="row" className="sticky left-0 z-10 bg-surface px-3 py-2 text-left font-normal">
                  <div className="flex items-center gap-2"><Avatar name={row.label} size={22} /><span className="truncate font-medium">{row.label}</span></div>
                </th>
                {row.buckets.map((b, i) => <Cell key={i} b={b} unit={unit} active={picked?.row === row.key && picked.index === i} onPick={() => setPicked(picked?.row === row.key && picked.index === i ? null : { row: row.key, index: i })} />)}
                <td className="px-2 text-right tabular-nums text-muted">{fmt(row.total)}{unit}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Legend />

      {sel && selBucket && <Detail module={module} ctx={ctx} row={sel} b={selBucket} bucket={bucket} unit={unit} onOpen={onOpen} records={records} />}

      {model.unscheduled.length > 0 && (
        <p className="text-xs text-muted">{model.unscheduled.length} record{model.unscheduled.length === 1 ? ' has' : 's have'} no date and {model.unscheduled.length === 1 ? 'is' : 'are'} not counted.</p>
      )}
    </div>
  )
}

const fmt = (n: number) => (Math.round(n * 10) / 10).toString()

function Cell({ b, unit, active, onPick }: { b: WorkloadBucket; unit: string; active: boolean; onPick: () => void }) {
  const level = loadLevel(b.ratio)
  const pct = Math.min(100, Math.round(b.ratio * 100))
  return (
    <td className="p-1 text-center">
      <button
        type="button"
        onClick={onPick}
        disabled={b.load === 0}
        aria-pressed={active}
        aria-label={`${fmt(b.load)}${unit} of ${fmt(b.capacity)}${unit} (${LEVEL_TEXT[level]})`}
        title={`${fmt(b.load)}${unit} of ${fmt(b.capacity)}${unit} · ${LEVEL_TEXT[level]}`}
        className={cn('relative mx-auto flex h-11 w-12 flex-col justify-end overflow-hidden rounded-md border bg-subtle/60 transition focus-visible:outline-2 focus-visible:outline-primary', active ? 'border-primary' : 'border-line', b.load > 0 && 'cursor-pointer hover:border-line-strong')}
      >
        <span className={cn('block w-full', BAR[level])} style={{ height: `${Math.max(b.load > 0 ? 8 : 0, pct)}%`, opacity: level === 'free' ? 0.4 : 0.85 }} />
        {b.load > 0 && <span className="absolute inset-0 flex items-center justify-center text-[11px] font-semibold text-fg mix-blend-normal">{fmt(b.load)}</span>}
      </button>
    </td>
  )
}

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
      {(['ok', 'full', 'over'] as LoadLevel[]).map((l) => <span key={l} className="inline-flex items-center gap-1.5"><span className={cn('size-2.5 rounded-sm', BAR[l])} />{LEVEL_TEXT[l]}</span>)}
    </div>
  )
}

function Detail({ module, ctx, row, b, bucket, unit, onOpen, records }: { module: ViewProps['module']; ctx: ViewProps['ctx']; row: WorkloadRow; b: WorkloadBucket; bucket: 'day' | 'week'; unit: string; onOpen: (id: string) => void; records: ViewProps['records'] }) {
  const items = records.filter((r) => b.recordIds.includes(r.id))
  return (
    <div className="rounded-xl border border-line bg-surface p-3" role="region" aria-label="Load details">
      <div className="mb-2 text-[13px]"><strong>{row.label}</strong> · {bucket === 'week' ? `week of ${format(b.start, 'MMM d')}` : format(b.start, 'EEE, MMM d')} · {fmt(b.load)}{unit} of {fmt(b.capacity)}{unit} ({Math.round(b.ratio * 100)}%)</div>
      <ul className="flex flex-wrap gap-1.5">
        {items.map((r) => <li key={r.id}><button type="button" onClick={() => onOpen(r.id)} className="rounded-md bg-subtle px-2 py-1 text-xs hover:bg-line focus-visible:outline-2 focus-visible:outline-primary">{recordTitle(module, r, ctx)}</button></li>)}
      </ul>
    </div>
  )
}
