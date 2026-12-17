import { addDays, addMonths, addWeeks, differenceInCalendarDays, format, startOfDay, startOfMonth, startOfWeek, startOfYear, subDays, subMonths, subYears } from 'date-fns'
import type { Activity, CrmRecord, Field, Module, Workflow, WorkflowRun } from '#/types'
import type { AdvancedWidgetConfig } from '#/engine/schema'
import {
  communicationSources, companiesSource, contactsSource, CONVERTED, dateOf, dealsSource, FAILED, hasOption, HIGH, invoicesSource, isMine, leadsSource,
  NOT_PAID, num, optionKeys, optionOf, OVERDUE, PAID, paymentsSource, raw, RESOLVED, ticketsSource, type DealsSource,
} from './sources'

/**
 * Advanced Analytics metrics. Pure functions: (workspace snapshot, widget options) -> what the widget shows. Each one reads
 * real records, the activity log or automation runs, and returns `missing` (naming the module it needs) or `empty` instead
 * of a number when there is nothing to measure. The definition of every metric is in registry.ts next to its widget.
 */

export type Fmt = { kind: 'money'; currency?: string } | { kind: 'number' } | { kind: 'percent' } | { kind: 'days' }

export interface Point {
  name: string
  value: number
  color?: string
}
export interface Series {
  name: string
  values: number[]
  color?: string
}
export interface Headline {
  label: string
  value: string
}

export type AdvData =
  | { kind: 'missing'; message: string }
  | { kind: 'empty'; message: string }
  | { kind: 'stream'; labels: string[]; layers: Series[]; total: number; delta: number | null; deltaAbs: number; fmt: Fmt; caption: string }
  | { kind: 'gauge'; center: number | null; centerLabel: string; rows: (Point & { share: number })[]; fmt: Fmt; chip?: string }
  | { kind: 'accent'; label: string; value: number; fmt: Fmt; delta: number | null; caption: string }
  | { kind: 'ticks'; label: string; value: number; fmt: Fmt; side?: Headline; fill: number | null; fillLabel?: string }
  | { kind: 'list'; label: string; total: number; fmt: Fmt; items: { name: string; date: string; value: number }[] }
  | { kind: 'goals'; goals: { name: string; current: number; target: number; fmt: Fmt }[] }
  | { kind: 'flow'; labels: string[]; top: Series & { previous?: number[] }; bottom: Series & { previous?: number[] }; fmt: Fmt; net: number }
  | { kind: 'assets'; total: number; recent: number; segments: { name: string; share: number; count: number; spark: number[]; change: number | null }[] }
  | { kind: 'volume'; labels: string[]; values: number[]; created: number[]; total: number; delta: number | null }
  | { kind: 'stat'; value: number | null; fmt: Fmt; caption: string; delta?: number | null; deltaUnit?: '%' | 'pp'; spark?: number[]; extra?: Headline[] }
  | { kind: 'bars'; items: Point[]; fmt: Fmt; caption: string; headline?: Headline; chart?: 'bar' | 'donut' }
  | { kind: 'series'; labels: string[]; series: Series[]; fmt: Fmt; caption: string; chart: 'line' | 'bar' | 'area'; stacked?: boolean; headline?: Headline }

export interface AnalyticsInput {
  /** modules the person may view */
  modules: Module[]
  /** live records of the workspace (trash excluded) */
  records: CrmRecord[]
  activities: Activity[]
  runs: WorkflowRun[]
  workflows: Workflow[]
  now: Date
  userId?: string
}

export const PALETTE = ['#FFFFFF', '#A9B2FF', '#FFB37A', '#E8FF1F', '#9CF0C9', '#FF9AC6']

// ---- periods ------------------------------------------------------------------------------------------------------

export type Range = NonNullable<AdvancedWidgetConfig['range']>
export const RANGE_LABEL: Record<Range, string> = { '30d': 'Last 30 days', '90d': 'Last 90 days', '6m': 'Last 6 months', '12m': 'Last 12 months', ytd: 'Year to date', all: 'All time' }
const RANGE_PHRASE: Record<Range, string> = { '30d': 'in 30 days', '90d': 'in 90 days', '6m': 'in 6 months', '12m': 'this year', ytd: 'year to date', all: 'all time' }

export interface Win {
  from?: Date
  to: Date
  prevFrom?: Date
  prevTo?: Date
}

export function windowOf(range: Range, now: Date): Win {
  const to = now
  const span = (from: Date): Win => ({ from, to, prevFrom: new Date(from.getTime() - (to.getTime() - from.getTime())), prevTo: from })
  switch (range) {
    case '30d': return span(startOfDay(subDays(now, 29)))
    case '90d': return span(startOfDay(subDays(now, 89)))
    case '6m': return span(startOfMonth(subMonths(now, 5)))
    case '12m': return span(startOfMonth(subMonths(now, 11)))
    case 'ytd': return { from: startOfYear(now), to, prevFrom: startOfYear(subYears(now, 1)), prevTo: subYears(now, 1) }
    default: return { to }
  }
}

export interface Bucket {
  start: Date
  end: Date
  label: string
}

/** time buckets covering the range: days for 30 days, weeks for 90 days, months otherwise (all time starts at the oldest record, at most 36 months) */
export function bucketsOf(range: Range, now: Date, earliest?: Date): Bucket[] {
  const out: Bucket[] = []
  if (range === '30d') {
    for (let d = startOfDay(subDays(now, 29)); d <= now; d = addDays(d, 1)) out.push({ start: d, end: addDays(d, 1), label: format(d, 'MMM d') })
    return out
  }
  if (range === '90d') {
    for (let d = startOfWeek(subDays(now, 89), { weekStartsOn: 1 }); d <= now; d = addWeeks(d, 1)) out.push({ start: d, end: addWeeks(d, 1), label: format(d, 'MMM d') })
    return out
  }
  const first = range === '6m' ? subMonths(now, 5) : range === '12m' ? subMonths(now, 11) : range === 'ytd' ? startOfYear(now) : (earliest && earliest < subMonths(now, 1) ? (earliest < subMonths(now, 35) ? subMonths(now, 35) : earliest) : subMonths(now, 5))
  const multiYear = startOfMonth(first).getFullYear() !== now.getFullYear()
  for (let d = startOfMonth(first); d <= now; d = addMonths(d, 1)) out.push({ start: d, end: addMonths(d, 1), label: format(d, multiYear && range === 'all' ? 'MMM yy' : 'MMM') })
  return out
}

const inWin = (d: Date | null, from?: Date, to?: Date) => !!d && (!from || d >= from) && (!to || d <= to)
const bucketIndex = (b: Bucket[], d: Date | null) => (d ? b.findIndex((x) => d >= x.start && d < x.end) : -1)
const created = (r: CrmRecord) => dateOf(r.createdAt)
const pct = (a: number, b: number): number | null => (b > 0 ? ((a - b) / b) * 100 : null)
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

// ---- shared reads ------------------------------------------------------------------------------------------------

function recordsOf(input: AnalyticsInput, m: Module, cfg: AdvancedWidgetConfig): CrmRecord[] {
  const list = input.records.filter((r) => r.moduleId === m.id && !r.deletedAt && !r.archived)
  return cfg.scope === 'mine' ? list.filter((r) => isMine(m, r, input.userId)) : list
}

export const moneyFmt = (f: Field | undefined): Fmt => (f?.type === 'currency' ? { kind: 'money', currency: f.currency } : f ? { kind: 'number' } : { kind: 'number' })

const missing = (message: string): AdvData => ({ kind: 'missing', message })
const empty = (message: string): AdvData => ({ kind: 'empty', message })

const NEED_DEALS = 'Needs a Deals module with an amount (currency) field and a stage field that has Won and Lost options.'

interface DealsCtx {
  ds: DealsSource & { amount: Field; stage: Field }
  recs: CrmRecord[]
}
function deals(input: AnalyticsInput, cfg: AdvancedWidgetConfig): DealsCtx | AdvData {
  const ds = dealsSource(input.modules)
  if (!ds) return missing(NEED_DEALS)
  if (!ds.stage || (!ds.won.size && !ds.lost.size)) return missing(`“${ds.module.name}” needs a stage field with Won and Lost options.`)
  if (!ds.amount) return missing(`“${ds.module.name}” needs an amount (currency) field.`)
  const recs = recordsOf(input, ds.module, cfg)
  if (!recs.length) return empty(`No ${ds.module.name.toLowerCase()} yet. This fills in as deals are added.`)
  return { ds: ds as DealsCtx['ds'], recs }
}
const isCtx = (x: DealsCtx | AdvData): x is DealsCtx => 'ds' in x

type Outcome = 'won' | 'lost' | 'open'
const outcomeOf = (ds: DealsSource, r: CrmRecord): Outcome => (hasOption(raw(r, ds.stage), ds.won) ? 'won' : hasOption(raw(r, ds.stage), ds.lost) ? 'lost' : 'open')
const amountOf = (ds: DealsSource, r: CrmRecord) => num(raw(r, ds.amount))
/** when a deal closed: its close-date field, else when it entered its current stage, else its last update */
export function closedAt(ds: DealsSource, r: CrmRecord): Date | null {
  return dateOf(raw(r, ds.close)) ?? dateOf(ds.stage ? r.stageEnteredAt?.[ds.stage.id] : undefined) ?? dateOf(r.updatedAt)
}

function earliestOf(recs: CrmRecord[]): Date | undefined {
  let min: Date | undefined
  for (const r of recs) {
    const d = created(r)
    if (d && (!min || d < min)) min = d
  }
  return min
}

const range = (cfg: AdvancedWidgetConfig, def: Range): Range => cfg.range ?? def

// ---- overview (finance-bento port) -------------------------------------------------------------------------------

/** cumulative value of every deal created by the end of each period, split by its current outcome */
export function pipelineStream(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const c = deals(input, cfg)
  if (!isCtx(c)) return c
  const rg = range(cfg, '12m')
  const b = bucketsOf(rg, input.now, earliestOf(c.recs))
  const layers: Record<Outcome, number[]> = { won: b.map(() => 0), open: b.map(() => 0), lost: b.map(() => 0) }
  for (const r of c.recs) {
    const d = created(r)
    if (!d) continue
    const o = outcomeOf(c.ds, r)
    const v = amountOf(c.ds, r)
    b.forEach((x, i) => { if (d < x.end) layers[o][i] += v })
  }
  const tot = (i: number) => layers.won[i] + layers.open[i]
  const last = b.length - 1
  const first = tot(0)
  return {
    kind: 'stream',
    labels: b.map((x) => x.label),
    layers: [{ name: 'Won', values: layers.won, color: PALETTE[0] }, { name: 'Open', values: layers.open, color: PALETTE[1] }, { name: 'Lost', values: layers.lost, color: PALETTE[2] }],
    total: tot(last),
    delta: pct(tot(last), first),
    deltaAbs: tot(last) - first,
    fmt: moneyFmt(c.ds.amount),
    caption: RANGE_PHRASE[rg],
  }
}

/** value of deals created in the period by outcome; centre = won value ÷ (won + lost) value */
export function allocationGauge(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const c = deals(input, cfg)
  if (!isCtx(c)) return c
  const w = windowOf(range(cfg, '12m'), input.now)
  const v: Record<Outcome, number> = { won: 0, open: 0, lost: 0 }
  let n = 0
  for (const r of c.recs) {
    if (!inWin(created(r), w.from, w.to)) continue
    v[outcomeOf(c.ds, r)] += amountOf(c.ds, r)
    n++
  }
  const total = v.won + v.open + v.lost
  if (!n) return empty('No deals were created in this period.')
  const closed = v.won + v.lost
  return {
    kind: 'gauge',
    center: closed > 0 ? Math.round((v.won / closed) * 100) : null,
    centerLabel: closed > 0 ? 'won by value' : 'no closed deals yet',
    chip: `${n} deal${n === 1 ? '' : 's'}`,
    fmt: moneyFmt(c.ds.amount),
    rows: [
      { name: 'Won', value: v.won, share: total ? v.won / total : 0, color: PALETTE[0] },
      { name: 'Open', value: v.open, share: total ? v.open / total : 0, color: PALETTE[1] },
      { name: 'Lost', value: v.lost, share: total ? v.lost / total : 0, color: PALETTE[2] },
    ],
  }
}

function wonIn(c: DealsCtx, from?: Date, to?: Date) {
  let value = 0, count = 0
  for (const r of c.recs) {
    if (outcomeOf(c.ds, r) !== 'won' || !inWin(closedAt(c.ds, r), from, to)) continue
    value += amountOf(c.ds, r)
    count++
  }
  return { value, count }
}

/** value of deals won (by close date) in the period, against the period before */
export function revenueTile(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const c = deals(input, cfg)
  if (!isCtx(c)) return c
  const rg = range(cfg, '30d')
  const w = windowOf(rg, input.now)
  const cur = wonIn(c, w.from, w.to)
  const prev = w.prevFrom ? wonIn(c, w.prevFrom, w.prevTo) : null
  return { kind: 'accent', label: 'Revenue won', value: cur.value, fmt: moneyFmt(c.ds.amount), delta: prev ? pct(cur.value, prev.value) : null, caption: `${cur.count} won · ${RANGE_LABEL[rg].toLowerCase()}` }
}

/** value of open deals; the tick bar is the probability-weighted share when deals carry a probability */
export function pipelineTile(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const c = deals(input, cfg)
  if (!isCtx(c)) return c
  let value = 0, count = 0, weighted = 0
  for (const r of c.recs) {
    if (outcomeOf(c.ds, r) !== 'open') continue
    const a = amountOf(c.ds, r)
    value += a
    count++
    if (c.ds.probability) weighted += a * Math.min(1, Math.max(0, num(raw(r, c.ds.probability)) / 100))
  }
  return { kind: 'ticks', label: 'Open pipeline', value, fmt: moneyFmt(c.ds.amount), side: { label: 'open', value: String(count) }, fill: c.ds.probability && value > 0 ? weighted / value : null, fillLabel: c.ds.probability ? 'weighted' : undefined }
}

/** the next three unpaid invoices by due date, or else the next three open deals by expected close date */
export function upcomingTile(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const today = startOfDay(input.now)
  const inv = invoicesSource(input.modules)
  if (inv?.due) {
    const paid = optionKeys(inv.status, PAID, NOT_PAID)
    const items = recordsOf(input, inv.module, cfg)
      .filter((r) => !hasOption(raw(r, inv.status), paid))
      .map((r) => ({ r, d: dateOf(raw(r, inv.due)) }))
      .filter((x) => x.d && x.d >= today)
      .sort((a, b) => a.d!.getTime() - b.d!.getTime())
      .slice(0, 3)
      .map(({ r, d }) => ({ name: titleOf(inv.module, r), date: format(d!, 'MMM d'), value: num(raw(r, inv.amount)) }))
    if (items.length) return { kind: 'list', label: 'Invoices due', total: sum(items.map((i) => i.value)), fmt: moneyFmt(inv.amount), items }
  }
  const c = deals(input, cfg)
  if (!isCtx(c)) return inv ? empty(`No unpaid ${inv.module.name.toLowerCase()} are due.`) : c
  if (!c.ds.close) return inv ? empty(`No unpaid ${inv.module.name.toLowerCase()} are due.`) : missing(`Needs an Invoices module with a due date, or an expected close date on “${c.ds.module.name}”.`)
  const items = c.recs
    .filter((r) => outcomeOf(c.ds, r) === 'open')
    .map((r) => ({ r, d: dateOf(raw(r, c.ds.close)) }))
    .filter((x) => x.d && x.d >= today)
    .sort((a, b) => a.d!.getTime() - b.d!.getTime())
    .slice(0, 3)
    .map(({ r, d }) => ({ name: titleOf(c.ds.module, r), date: format(d!, 'MMM d'), value: amountOf(c.ds, r) }))
  if (!items.length) return empty('No open deals are expected to close from today on.')
  return { kind: 'list', label: 'Next closes', total: sum(items.map((i) => i.value)), fmt: moneyFmt(c.ds.amount), items }
}

export function titleOf(m: Module, r: CrmRecord): string {
  const f = m.fields.find((x) => x.id === m.titleFieldId) ?? m.fields.find((x) => x.type === 'shortText')
  const v = f ? r.data[f.id] : undefined
  return typeof v === 'string' && v.trim() ? v.trim() : `${m.singularName ?? m.name} ${r.id.slice(-4)}`
}

/** won value and won count in the period against the targets set on the widget */
export function goalsTile(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  if (!cfg.goalRevenue && !cfg.goalDeals) return empty('Set a revenue or deals goal in this widget’s settings.')
  const c = deals(input, cfg)
  if (!isCtx(c)) return c
  const w = windowOf(range(cfg, '30d'), input.now)
  const won = wonIn(c, w.from, w.to)
  const goals: { name: string; current: number; target: number; fmt: Fmt }[] = []
  if (cfg.goalRevenue) goals.push({ name: 'Revenue', current: won.value, target: cfg.goalRevenue, fmt: moneyFmt(c.ds.amount) })
  if (cfg.goalDeals) goals.push({ name: 'Deals won', current: won.count, target: cfg.goalDeals, fmt: { kind: 'number' } })
  return { kind: 'goals', goals }
}

/** won value (above) and lost value (below) per month by close date; the faint lines are the same months a year earlier */
export function cashFlow(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const c = deals(input, cfg)
  if (!isCtx(c)) return c
  const months = range(cfg, '6m') === '12m' || cfg.range === 'ytd' || cfg.range === 'all' ? 12 : 6
  const b = bucketsOf(months === 12 ? '12m' : '6m', input.now)
  const zero = () => b.map(() => 0)
  const won = zero(), lost = zero(), wonPrev = zero(), lostPrev = zero()
  for (const r of c.recs) {
    const o = outcomeOf(c.ds, r)
    if (o === 'open') continue
    const d = closedAt(c.ds, r)
    const v = amountOf(c.ds, r)
    const i = bucketIndex(b, d)
    if (i >= 0) (o === 'won' ? won : lost)[i] += v
    const j = bucketIndex(b, d ? addMonths(d, 12) : null)
    if (j >= 0) (o === 'won' ? wonPrev : lostPrev)[j] += v
  }
  if (!sum(won) && !sum(lost) && !sum(wonPrev) && !sum(lostPrev)) return empty('No deals were won or lost in these months.')
  return {
    kind: 'flow',
    labels: b.map((x) => x.label),
    top: { name: 'Won', values: won, previous: sum(wonPrev) ? wonPrev : undefined },
    bottom: { name: 'Lost', values: lost, previous: sum(lostPrev) ? lostPrev : undefined },
    fmt: moneyFmt(c.ds.amount),
    net: (sum(won) - sum(lost)) / b.length,
  }
}

/** records per module (top three by size), each with records created per day over the last 7 days */
export function dataGrowth(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const days = Array.from({ length: 7 }, (_, i) => startOfDay(subDays(input.now, 6 - i)))
  const weekAgo = days[0]
  const twoWeeksAgo = subDays(weekAgo, 7)
  const dayAgo = subDays(input.now, 1)
  let total = 0, recent = 0
  const rows = input.modules
    .filter((m) => !m.archived && !m.system)
    .map((m) => {
      const recs = recordsOf(input, m, cfg)
      total += recs.length
      const spark = days.map(() => 0)
      let prev = 0
      for (const r of recs) {
        const d = created(r)
        if (!d) continue
        if (d >= dayAgo) recent++
        if (d >= weekAgo) spark[Math.min(6, differenceInCalendarDays(d, weekAgo))]++
        else if (d >= twoWeeksAgo) prev++
      }
      return { name: m.name, count: recs.length, spark, change: pct(sum(spark), prev) }
    })
    .filter((r) => r.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
  if (!rows.length) return empty('No records yet.')
  const top = sum(rows.map((r) => r.count))
  return { kind: 'assets', total, recent, segments: rows.map((r) => ({ ...r, share: r.count / top })) }
}

/** entries in the workspace activity log per day for the last 7 days (records created are the bright part) */
export function activityVolume(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const days = Array.from({ length: 7 }, (_, i) => startOfDay(subDays(input.now, 6 - i)))
  const values = days.map(() => 0)
  const createdN = days.map(() => 0)
  const weekAgo = days[0]
  let prev = 0
  for (const a of input.activities) {
    if (cfg.scope === 'mine' && a.userId !== input.userId) continue
    const d = dateOf(a.timestamp)
    if (!d) continue
    if (d >= weekAgo) {
      const i = Math.min(6, differenceInCalendarDays(d, weekAgo))
      values[i]++
      if (/creat/i.test(a.action)) createdN[i]++
    } else if (d >= subDays(weekAgo, 7)) prev++
  }
  const total = sum(values)
  if (!total && !prev) return empty('No activity in the last 7 days.')
  return { kind: 'volume', labels: days.map((d) => format(d, 'EEE')), values, created: createdN, total, delta: pct(total, prev) }
}

// ---- CRM ---------------------------------------------------------------------------------------------------------

function newPerBucket(recs: CrmRecord[], b: Bucket[]): number[] {
  const out = b.map(() => 0)
  for (const r of recs) {
    const i = bucketIndex(b, created(r))
    if (i >= 0) out[i]++
  }
  return out
}

/** new contacts per period (bars) and the running total of contacts */
export function contactsGrowth(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const m = contactsSource(input.modules)
  if (!m) return missing('Needs a Contacts module.')
  const recs = recordsOf(input, m, cfg)
  if (!recs.length) return empty('No contacts yet.')
  const rg = range(cfg, '12m')
  const b = bucketsOf(rg, input.now, earliestOf(recs))
  const fresh = newPerBucket(recs, b)
  return { kind: 'series', labels: b.map((x) => x.label), series: [{ name: `New ${m.name.toLowerCase()}`, values: fresh, color: PALETTE[0] }], fmt: { kind: 'number' }, chart: 'bar', caption: RANGE_LABEL[rg], headline: { label: `${m.name} · +${sum(fresh)} new`, value: recs.length.toLocaleString() } }
}

/** companies in the workspace, new ones in the period, and the change against the period before */
export function companiesStat(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const m = companiesSource(input.modules)
  if (!m) return missing('Needs a Companies module.')
  const recs = recordsOf(input, m, cfg)
  if (!recs.length) return empty('No companies yet.')
  const rg = range(cfg, '90d')
  const w = windowOf(rg, input.now)
  const cur = recs.filter((r) => inWin(created(r), w.from, w.to)).length
  const prev = w.prevFrom ? recs.filter((r) => inWin(created(r), w.prevFrom, w.prevTo)).length : 0
  return { kind: 'stat', value: recs.length, fmt: { kind: 'number' }, caption: `${m.name} in total`, delta: w.prevFrom ? pct(cur, prev) : null, spark: newPerBucket(recs, bucketsOf(rg, input.now, earliestOf(recs))), extra: [{ label: `New · ${RANGE_LABEL[rg].toLowerCase()}`, value: String(cur) }] }
}

/** leads created in the period that reached a converted status, and leads per status */
export function leadConversion(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const s = leadsSource(input.modules)
  if (!s) return missing('Needs a Leads module with a status field.')
  if (!s.status) return missing(`“${s.module.name}” needs a status field (for example New, Qualified, Converted).`)
  const w = windowOf(range(cfg, '90d'), input.now)
  const recs = recordsOf(input, s.module, cfg).filter((r) => inWin(created(r), w.from, w.to))
  if (!recs.length) return empty('No leads were created in this period.')
  const conv = optionKeys(s.status, CONVERTED)
  const converted = recs.filter((r) => hasOption(raw(r, s.status), conv)).length
  const items = (s.status.options ?? []).map((o, i) => ({ name: o.label, value: recs.filter((r) => optionOf(s.status, raw(r, s.status))?.id === o.id).length, color: PALETTE[i % PALETTE.length] }))
  return { kind: 'bars', items, fmt: { kind: 'number' }, caption: `${recs.length} leads`, headline: { label: 'Converted', value: `${Math.round((converted / recs.length) * 100)}%` } }
}

// ---- Sales -------------------------------------------------------------------------------------------------------

/** won ÷ (won + lost) by count, for deals closed in the period; change in percentage points against the period before */
export function winRate(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const c = deals(input, cfg)
  if (!isCtx(c)) return c
  const rg = range(cfg, '90d')
  const w = windowOf(rg, input.now)
  const rate = (from?: Date, to?: Date) => {
    let won = 0, lost = 0, value = 0
    for (const r of c.recs) {
      const o = outcomeOf(c.ds, r)
      if (o === 'open' || !inWin(closedAt(c.ds, r), from, to)) continue
      if (o === 'won') { won++; value += amountOf(c.ds, r) } else lost++
    }
    return { won, lost, value, rate: won + lost ? (won / (won + lost)) * 100 : null }
  }
  const cur = rate(w.from, w.to)
  const prev = w.prevFrom ? rate(w.prevFrom, w.prevTo) : null
  if (cur.rate === null) return empty('No deals were won or lost in this period.')
  return {
    kind: 'stat', value: cur.rate, fmt: { kind: 'percent' }, caption: `Win rate · ${RANGE_LABEL[rg].toLowerCase()}`,
    delta: prev?.rate != null ? cur.rate - prev.rate : null, deltaUnit: 'pp',
    extra: [{ label: 'Won', value: String(cur.won) }, { label: 'Lost', value: String(cur.lost) }, { label: 'Avg won deal', value: formatValue(cur.won ? cur.value / cur.won : 0, moneyFmt(c.ds.amount), true) }],
  }
}

/** value of deals in each stage (deals created in the period; all time shows every deal) */
export function pipelineByStage(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const c = deals(input, cfg)
  if (!isCtx(c)) return c
  const w = windowOf(range(cfg, 'all'), input.now)
  const recs = c.recs.filter((r) => inWin(created(r), w.from, w.to))
  if (!recs.length) return empty('No deals in this period.')
  const items = (c.ds.stage.options ?? []).map((o, i) => ({ name: o.label, value: sum(recs.filter((r) => optionOf(c.ds.stage, raw(r, c.ds.stage))?.id === o.id).map((r) => amountOf(c.ds, r))), color: o.color ?? PALETTE[i % PALETTE.length] }))
  const open = sum(recs.filter((r) => outcomeOf(c.ds, r) === 'open').map((r) => amountOf(c.ds, r)))
  return { kind: 'bars', items, fmt: moneyFmt(c.ds.amount), caption: `${recs.length} deals`, headline: { label: 'Open value', value: formatValue(open, moneyFmt(c.ds.amount), true) } }
}

/** average days from a deal being created to being won, for deals won in the period */
export function salesCycle(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const c = deals(input, cfg)
  if (!isCtx(c)) return c
  const rg = range(cfg, '12m')
  const w = windowOf(rg, input.now)
  const days: number[] = []
  for (const r of c.recs) {
    if (outcomeOf(c.ds, r) !== 'won') continue
    const end = closedAt(c.ds, r)
    const start = created(r)
    if (!end || !start || !inWin(end, w.from, w.to)) continue
    days.push(Math.max(0, differenceInCalendarDays(end, start)))
  }
  if (!days.length) return empty('No deals were won in this period.')
  const sorted = [...days].sort((a, b) => a - b)
  return { kind: 'stat', value: sum(days) / days.length, fmt: { kind: 'days' }, caption: `Average sales cycle · ${RANGE_LABEL[rg].toLowerCase()}`, extra: [{ label: 'Median', value: `${sorted[Math.floor(sorted.length / 2)]} d` }, { label: 'Deals won', value: String(days.length) }] }
}

// ---- Financial ---------------------------------------------------------------------------------------------------

/** won deal value per period by close date, plus collected payments when a Payments module exists */
export function revenueTrend(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const c = deals(input, cfg)
  const pay = paymentsSource(input.modules)
  if (!isCtx(c) && !pay) return c as AdvData
  const rg = range(cfg, '12m')
  const b = bucketsOf(rg, input.now, isCtx(c) ? earliestOf(c.recs) : undefined)
  const series: Series[] = []
  let fmt: Fmt = { kind: 'number' }
  if (isCtx(c)) {
    const won = b.map(() => 0)
    for (const r of c.recs) {
      if (outcomeOf(c.ds, r) !== 'won') continue
      const i = bucketIndex(b, closedAt(c.ds, r))
      if (i >= 0) won[i] += amountOf(c.ds, r)
    }
    series.push({ name: 'Won deals', values: won, color: PALETTE[0] })
    fmt = moneyFmt(c.ds.amount)
  }
  if (pay?.amount) {
    const ok = optionKeys(pay.status, PAID, NOT_PAID)
    const got = b.map(() => 0)
    for (const r of recordsOf(input, pay.module, cfg)) {
      if (pay.status && !hasOption(raw(r, pay.status), ok)) continue
      const i = bucketIndex(b, dateOf(raw(r, pay.due)) ?? created(r))
      if (i >= 0) got[i] += num(raw(r, pay.amount))
    }
    series.push({ name: `${pay.module.name} collected`, values: got, color: PALETTE[3] })
    if (fmt.kind !== 'money') fmt = moneyFmt(pay.amount)
  }
  const total = sum(series[0]?.values ?? [])
  if (!series.some((s) => sum(s.values) > 0)) return empty('No revenue recorded in this period.')
  return { kind: 'series', labels: b.map((x) => x.label), series, fmt, chart: 'area', caption: RANGE_LABEL[rg], headline: { label: series[0].name, value: formatValue(total, fmt, true) } }
}

/** invoice amounts (or counts) per status; outstanding = amount of invoices not marked paid */
export function invoicesStatus(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const s = invoicesSource(input.modules)
  if (!s) return missing('Needs an Invoices module (with a status and an amount). It appears here once invoices exist.')
  if (!s.status) return missing(`“${s.module.name}” needs a status field (Paid, Unpaid, Pending, Overdue).`)
  const w = windowOf(range(cfg, 'all'), input.now)
  const recs = recordsOf(input, s.module, cfg).filter((r) => inWin(created(r), w.from, w.to))
  if (!recs.length) return empty('No invoices in this period.')
  const val = (r: CrmRecord) => (s.amount ? num(raw(r, s.amount)) : 1)
  const fmt = s.amount ? moneyFmt(s.amount) : ({ kind: 'number' } as Fmt)
  const items = (s.status.options ?? []).map((o, i) => ({ name: o.label, value: sum(recs.filter((r) => optionOf(s.status, raw(r, s.status))?.id === o.id).map(val)), color: o.color ?? PALETTE[i % PALETTE.length] }))
  const paid = optionKeys(s.status, PAID, NOT_PAID)
  const overdueKeys = optionKeys(s.status, OVERDUE)
  const today = startOfDay(input.now)
  const unpaid = recs.filter((r) => !hasOption(raw(r, s.status), paid))
  const overdue = unpaid.filter((r) => hasOption(raw(r, s.status), overdueKeys) || (s.due && (dateOf(raw(r, s.due)) ?? today) < today)).length
  return { kind: 'bars', items, fmt, caption: `${recs.length} invoices · ${overdue} overdue`, headline: { label: 'Outstanding', value: formatValue(sum(unpaid.map(val)), fmt, true) } }
}

/** payments marked paid / succeeded per period; failed or refunded ones are counted separately */
export function paymentsCollected(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const s = paymentsSource(input.modules)
  if (!s) return missing('Needs a Payments module (with an amount and a status). It appears here once payments are tracked.')
  if (!s.amount) return missing(`“${s.module.name}” needs an amount (currency) field.`)
  const recs = recordsOf(input, s.module, cfg)
  if (!recs.length) return empty('No payments yet.')
  const rg = range(cfg, '6m')
  const b = bucketsOf(rg, input.now, earliestOf(recs))
  const ok = optionKeys(s.status, PAID, NOT_PAID)
  const bad = optionKeys(s.status, FAILED)
  const got = b.map(() => 0)
  let failed = 0
  for (const r of recs) {
    const i = bucketIndex(b, dateOf(raw(r, s.due)) ?? created(r))
    if (i < 0) continue
    if (s.status && hasOption(raw(r, s.status), bad)) failed++
    else if (!s.status || hasOption(raw(r, s.status), ok)) got[i] += num(raw(r, s.amount))
  }
  const fmt = moneyFmt(s.amount)
  return { kind: 'series', labels: b.map((x) => x.label), series: [{ name: 'Collected', values: got, color: PALETTE[3] }], fmt, chart: 'bar', caption: `${failed} failed or refunded`, headline: { label: `Collected · ${RANGE_LABEL[rg].toLowerCase()}`, value: formatValue(sum(got), fmt, true) } }
}

// ---- Communication -----------------------------------------------------------------------------------------------

function channelCounts(input: AnalyticsInput, cfg: AdvancedWidgetConfig, from?: Date, to?: Date) {
  const counts = new Map<string, number>()
  let any = false
  for (const src of communicationSources(input.modules)) {
    for (const r of recordsOf(input, src.module, cfg)) {
      any = true
      if (!inWin(created(r), from, to)) continue
      const name = optionOf(src.type, raw(r, src.type))?.label ?? src.module.name
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
  }
  return { counts, any }
}

const NEED_COMM = 'Needs a module that logs conversations, such as Activities, Emails, Calls, Meetings or Messages.'

/** conversations logged in the period per channel (the record's type, or its module when it has no type) */
export function commChannels(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  if (!communicationSources(input.modules).length) return missing(NEED_COMM)
  const rg = range(cfg, '30d')
  const w = windowOf(rg, input.now)
  const { counts } = channelCounts(input, cfg, w.from, w.to)
  const items = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name, value], i) => ({ name, value, color: PALETTE[i % PALETTE.length] }))
  if (!items.length) return empty('No conversations were logged in this period.')
  return { kind: 'bars', items, fmt: { kind: 'number' }, caption: RANGE_LABEL[rg], headline: { label: 'Conversations', value: String(sum(items.map((i) => i.value))) }, chart: cfg.chart === 'donut' ? 'donut' : 'bar' }
}

/** conversations logged per period, across every communication module */
export function commVolume(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const srcs = communicationSources(input.modules)
  if (!srcs.length) return missing(NEED_COMM)
  const rg = range(cfg, '90d')
  const all = srcs.flatMap((s) => recordsOf(input, s.module, cfg))
  if (!all.length) return empty('No conversations logged yet.')
  const b = bucketsOf(rg, input.now, earliestOf(all))
  const series = srcs.slice(0, 4).map((s, i) => ({ name: s.module.name, values: newPerBucket(recordsOf(input, s.module, cfg), b), color: PALETTE[i % PALETTE.length] }))
  return { kind: 'series', labels: b.map((x) => x.label), series, fmt: { kind: 'number' }, chart: 'bar', stacked: true, caption: RANGE_LABEL[rg], headline: { label: 'Logged', value: String(sum(series.flatMap((s) => s.values))) } }
}

// ---- Support -----------------------------------------------------------------------------------------------------

const NEED_TICKETS = 'Needs a Tickets module (with a status). It appears here once support tickets exist.'

/** tickets per status; open = every ticket whose status is not resolved or closed */
export function ticketsStatus(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const s = ticketsSource(input.modules)
  if (!s) return missing(NEED_TICKETS)
  if (!s.status) return missing(`“${s.module.name}” needs a status field (Open, Pending, In Progress, Resolved).`)
  const w = windowOf(range(cfg, 'all'), input.now)
  const recs = recordsOf(input, s.module, cfg).filter((r) => inWin(created(r), w.from, w.to))
  if (!recs.length) return empty('No tickets in this period.')
  const done = optionKeys(s.status, RESOLVED)
  const items = (s.status.options ?? []).map((o, i) => ({ name: o.label, value: recs.filter((r) => optionOf(s.status, raw(r, s.status))?.id === o.id).length, color: o.color ?? PALETTE[i % PALETTE.length] }))
  const open = recs.filter((r) => !hasOption(raw(r, s.status), done)).length
  return { kind: 'bars', items, fmt: { kind: 'number' }, caption: `${recs.length} tickets`, headline: { label: 'Open', value: String(open) }, chart: cfg.chart === 'donut' ? 'donut' : 'bar' }
}

/** average days from a ticket being opened to being resolved, for tickets resolved in the period */
export function ticketResolution(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const s = ticketsSource(input.modules)
  if (!s) return missing(NEED_TICKETS)
  if (!s.status) return missing(`“${s.module.name}” needs a status field.`)
  const rg = range(cfg, '30d')
  const w = windowOf(rg, input.now)
  const done = optionKeys(s.status, RESOLVED)
  const high = optionKeys(s.priority, HIGH)
  const recs = recordsOf(input, s.module, cfg)
  if (!recs.length) return empty('No tickets yet.')
  const days: number[] = []
  let open = 0, urgent = 0
  for (const r of recs) {
    if (!hasOption(raw(r, s.status), done)) {
      open++
      if (s.priority && hasOption(raw(r, s.priority), high)) urgent++
      continue
    }
    const end = dateOf(r.stageEnteredAt?.[s.status.id]) ?? dateOf(r.updatedAt)
    const start = created(r)
    if (end && start && inWin(end, w.from, w.to)) days.push(Math.max(0, (end.getTime() - start.getTime()) / 864e5))
  }
  const extra = [{ label: 'Resolved', value: String(days.length) }, { label: 'Open', value: String(open) }]
  if (s.priority) extra.push({ label: 'Urgent open', value: String(urgent) })
  return { kind: 'stat', value: days.length ? sum(days) / days.length : null, fmt: { kind: 'days' }, caption: `Average resolution · ${RANGE_LABEL[rg].toLowerCase()}`, extra }
}

// ---- Automation --------------------------------------------------------------------------------------------------

/** automation runs per period, succeeded vs failed; success rate = succeeded ÷ (succeeded + failed) */
export function automationRuns(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  if (!input.runs.length && !input.workflows.length) return missing('Needs at least one workflow. Runs appear here as automations fire.')
  const rg = range(cfg, '30d')
  const b = bucketsOf(rg, input.now)
  const ok = b.map(() => 0), bad = b.map(() => 0)
  for (const r of input.runs) {
    const i = bucketIndex(b, dateOf(r.at))
    if (i < 0) continue
    if (r.status === 'success') ok[i]++
    else if (r.status === 'error') bad[i]++
  }
  const s = sum(ok), f = sum(bad)
  if (!s && !f) return empty('No automation runs in this period.')
  return { kind: 'series', labels: b.map((x) => x.label), series: [{ name: 'Succeeded', values: ok, color: PALETTE[4] }, { name: 'Failed', values: bad, color: PALETTE[2] }], fmt: { kind: 'number' }, chart: 'bar', stacked: true, caption: `${s + f} runs`, headline: { label: 'Success rate', value: `${Math.round((s / (s + f)) * 100)}%` } }
}

/** runs per workflow in the period, and how many workflows are switched on */
export function automationWorkflows(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  if (!input.workflows.length) return missing('Needs at least one workflow.')
  const w = windowOf(range(cfg, '30d'), input.now)
  const counts = new Map<string, number>()
  for (const r of input.runs) {
    if (!inWin(dateOf(r.at), w.from, w.to)) continue
    counts.set(r.workflowName, (counts.get(r.workflowName) ?? 0) + 1)
  }
  const items = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, value], i) => ({ name, value, color: PALETTE[i % PALETTE.length] }))
  const on = input.workflows.filter((x) => x.enabled).length
  if (!items.length) return { kind: 'bars', items: [], fmt: { kind: 'number' }, caption: 'No runs in this period', headline: { label: 'Active workflows', value: `${on} / ${input.workflows.length}` } }
  return { kind: 'bars', items, fmt: { kind: 'number' }, caption: 'Runs per workflow', headline: { label: 'Active workflows', value: `${on} / ${input.workflows.length}` } }
}

// ---- Custom reports ------------------------------------------------------------------------------------------------

/** any module: count (or sum of a number field) grouped by a choice field, or over time */
export function customReport(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const m = input.modules.find((x) => x.id === cfg.modules?.[0])
  if (!m) return empty('Choose a module for this report in the widget settings.')
  const field = cfg.field ? m.fields.find((f) => f.id === cfg.field) : undefined
  const fmt: Fmt = field?.type === 'currency' ? { kind: 'money', currency: field.currency } : field?.type === 'percentage' ? { kind: 'percent' } : { kind: 'number' }
  const rg = range(cfg, '12m')
  const w = windowOf(rg, input.now)
  const recs = recordsOf(input, m, cfg).filter((r) => inWin(created(r), w.from, w.to))
  const val = (r: CrmRecord) => (field ? num(raw(r, field)) : 1)
  const metric = field ? `Sum of ${field.label}` : 'Records'
  const group = cfg.groupBy ? m.fields.find((f) => f.id === cfg.groupBy) : undefined
  if (group?.options?.length) {
    if (!recs.length) return empty(`No ${m.name.toLowerCase()} in this period.`)
    const items = group.options.map((o, i) => ({ name: o.label, value: sum(recs.filter((r) => optionOf(group, raw(r, group))?.id === o.id).map(val)), color: o.color ?? PALETTE[i % PALETTE.length] }))
    return { kind: 'bars', items, fmt, caption: `${metric} by ${group.label} · ${RANGE_LABEL[rg].toLowerCase()}`, headline: { label: m.name, value: formatValue(sum(items.map((i) => i.value)), fmt, true) }, chart: cfg.chart === 'donut' ? 'donut' : 'bar' }
  }
  const all = recordsOf(input, m, cfg)
  if (!all.length) return empty(`No ${m.name.toLowerCase()} yet.`)
  const b = bucketsOf(rg, input.now, earliestOf(all))
  const values = b.map(() => 0)
  const dateF = group && (group.type === 'date' || group.type === 'datetime') ? group : undefined
  for (const r of all) {
    const i = bucketIndex(b, dateF ? dateOf(raw(r, dateF)) : created(r))
    if (i >= 0) values[i] += val(r)
  }
  return { kind: 'series', labels: b.map((x) => x.label), series: [{ name: metric, values, color: PALETTE[0] }], fmt, chart: cfg.chart === 'bar' ? 'bar' : 'line', caption: `${metric} by ${dateF ? dateF.label : 'created date'}`, headline: { label: m.name, value: formatValue(sum(values), fmt, true) } }
}

/** new records per period for up to four modules side by side (the largest three when none are chosen) */
export function compareModules(input: AnalyticsInput, cfg: AdvancedWidgetConfig): AdvData {
  const live = input.modules.filter((m) => !m.archived && !m.system)
  const chosen = (cfg.modules ?? []).map((id) => live.find((m) => m.id === id)).filter((m): m is Module => !!m)
  const mods = chosen.length ? chosen : [...live].sort((a, b) => recordsOf(input, b, cfg).length - recordsOf(input, a, cfg).length).slice(0, 3)
  const all = mods.flatMap((m) => recordsOf(input, m, cfg))
  if (!all.length) return empty('No records yet.')
  const rg = range(cfg, '12m')
  const b = bucketsOf(rg, input.now, earliestOf(all))
  const series = mods.map((m, i) => ({ name: m.name, values: newPerBucket(recordsOf(input, m, cfg), b), color: PALETTE[i % PALETTE.length] }))
  return { kind: 'series', labels: b.map((x) => x.label), series, fmt: { kind: 'number' }, chart: cfg.chart === 'bar' ? 'bar' : 'line', caption: `New records · ${RANGE_LABEL[rg].toLowerCase()}` }
}

// ---- formatting --------------------------------------------------------------------------------------------------

export function formatValue(v: number | null, fmt: Fmt, compact = false): string {
  if (v === null || !Number.isFinite(v)) return '—'
  switch (fmt.kind) {
    case 'percent': return `${Math.round(v * 10) / 10}%`
    case 'days': return `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)} d`
    case 'money': {
      const currency = fmt.currency && /^[A-Z]{3}$/.test(fmt.currency) ? fmt.currency : 'USD'
      try {
        return new Intl.NumberFormat('en-US', { style: 'currency', currency, notation: compact && Math.abs(v) >= 10000 ? 'compact' : 'standard', maximumFractionDigits: compact && Math.abs(v) >= 10000 ? 1 : 0 }).format(v)
      } catch {
        return `${currency} ${Math.round(v).toLocaleString('en-US')}`
      }
    }
    default:
      return new Intl.NumberFormat('en-US', { notation: compact && Math.abs(v) >= 10000 ? 'compact' : 'standard', maximumFractionDigits: compact ? 1 : 2 }).format(v)
  }
}

export const formatDelta = (d: number | null | undefined, unit: '%' | 'pp' = '%'): string | null => (d === null || d === undefined || !Number.isFinite(d) ? null : `${d >= 0 ? '↑' : '↓'} ${Math.abs(d).toFixed(1)}${unit === 'pp' ? ' pp' : '%'}`)
