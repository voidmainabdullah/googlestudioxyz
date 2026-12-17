import { ArrowDownRight, ArrowRight, ArrowUpRight } from 'lucide-react'
import { cn } from '#/utils/id'

export interface MetricView { label: string; value: string; note?: string; tone?: 'neutral' | 'good' | 'bad'; change?: { text: string; direction: 'up' | 'down' | 'flat'; good?: boolean }; unavailable?: boolean }

/** One real figure. A missing figure shows a dash and says so; a change chip appears only when a real earlier figure was compared. */
export function MetricCard({ label, value, note, tone = 'neutral', change, unavailable }: MetricView) {
  const Arrow = change?.direction === 'up' ? ArrowUpRight : change?.direction === 'down' ? ArrowDownRight : ArrowRight
  return (
    <div className="min-w-0 px-3.5 py-3" data-testid="metric-card" data-unavailable={unavailable ? 'true' : undefined}>
      <p className="truncate text-[11.5px] font-medium uppercase tracking-wide text-muted" title={label}>{label}</p>
      <p className={cn('mt-1 text-[22px] font-semibold leading-7 tracking-[-0.01em] tabular-nums', unavailable && 'text-muted', tone === 'good' && 'text-success', tone === 'bad' && 'text-danger')}>{unavailable ? '\u2014' : value}</p>
      {change && !unavailable && <p className={cn('mt-0.5 inline-flex items-center gap-0.5 text-[12px] tabular-nums', change.good === true ? 'text-success' : change.good === false ? 'text-danger' : 'text-muted')}><Arrow size={12} aria-hidden="true" />{change.text}</p>}
      {(note || unavailable) && <p className="mt-0.5 text-[11.5px] leading-4 text-muted">{unavailable ? note ?? 'Not available' : note}</p>}
    </div>
  )
}

/** The KPI strip: one bordered container with hairline dividers, so a handful of numbers reads as a row, not as a stack of cards. */
export function MetricGrid({ metrics, className }: { metrics: MetricView[]; className?: string }) {
  if (!metrics.length) return null
  return (
    <div className={cn('grid grid-cols-2 overflow-hidden rounded-xl border border-line bg-app sm:grid-cols-[repeat(auto-fit,minmax(150px,1fr))] [&>*]:border-line [&>*:not(:nth-child(2n+1))]:border-l [&>*:nth-child(n+3)]:border-t sm:[&>*]:!border-t-0 sm:[&>*:not(:first-child)]:!border-l', className)} role="list" aria-label="Key figures">
      {metrics.map((m, i) => <div role="listitem" key={`${m.label}-${i}`} className="contents"><MetricCard {...m} /></div>)}
    </div>
  )
}
