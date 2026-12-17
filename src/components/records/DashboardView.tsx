import { useMemo } from 'react'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from 'recharts'
import { buildDashboard, type Slice } from '#/services/viewData'
import { OPTION_COLORS } from '#/utils/fieldTypes'
import { Card, EmptyState } from '#/components/ui/misc'
import { Icon } from '#/components/ui/Icon'
import type { ViewProps } from './viewTypes'

const tick = { fontSize: 11, fill: 'var(--muted)' }
const tip = { contentStyle: { background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 8, fontSize: 12, color: 'var(--fg)' }, itemStyle: { color: 'var(--fg)' } }
const colorOf = (s: Slice, i: number) => s.color ?? OPTION_COLORS[i % OPTION_COLORS.length]
const nf = (n: number) => new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(n)

/** Dashboard: totals and charts for the records the toolbar filters currently select. */
export function DashboardView({ module, records, ctx }: ViewProps) {
  const d = useMemo(() => buildDashboard(module, records, ctx), [module, records, ctx])
  if (!records.length) return <EmptyState icon="LayoutDashboard" title="No data to chart" description={`Add ${module.name.toLowerCase()} records (or clear the filters) and the charts fill in.`} />
  const [first, ...rest] = d.breakdowns
  const stats: { label: string; value: string; icon: string; tone?: string }[] = [
    { label: 'Records', value: nf(d.total), icon: module.icon },
    { label: 'New this week', value: nf(d.createdLast7), icon: 'Plus' },
    { label: 'Edited this week', value: nf(d.updatedLast7), icon: 'Pencil' },
    ...(d.completion !== null ? [{ label: 'Completed', value: `${d.completion}%`, icon: 'CircleCheck', tone: 'text-st-done' }] : []),
    ...(d.overdue ? [{ label: 'Overdue', value: nf(d.overdue), icon: 'Clock', tone: 'text-danger' }] : []),
    ...(d.numeric ? [{ label: `Total ${d.numeric.field.label.toLowerCase()}`, value: nf(d.numeric.sum), icon: 'DollarSign' }, { label: `Average ${d.numeric.field.label.toLowerCase()}`, value: nf(d.numeric.avg), icon: 'Sigma' }] : []),
  ]
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
        {stats.map((s) => (
          <Card key={s.label} className="p-3.5">
            <div className="flex items-center gap-1.5 text-xs text-muted"><Icon name={s.icon} size={13} />{s.label}</div>
            <div className={`mt-1 text-2xl font-semibold tabular-nums ${s.tone ?? ''}`}>{s.value}</div>
          </Card>
        ))}
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <Card className="p-4">
          <h3 className="mb-3 text-sm font-semibold">Created in the last 30 days <span className="font-normal text-muted">({d.createdLast30})</span></h3>
          <div className="h-56" role="img" aria-label="Records created per day over the last 30 days">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={d.series} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                <defs><linearGradient id="dash-created" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--primary)" stopOpacity={0.35} /><stop offset="100%" stopColor="var(--primary)" stopOpacity={0} /></linearGradient></defs>
                <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="label" tick={tick} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={28} />
                <YAxis tick={tick} tickLine={false} axisLine={false} allowDecimals={false} />
                <RTooltip {...tip} />
                <Area type="monotone" dataKey="value" name="Created" stroke="var(--primary)" strokeWidth={2} fill="url(#dash-created)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>
        {first && first.slices.length > 0 && (
          <Card className="p-4">
            <h3 className="mb-3 text-sm font-semibold">By {first.field.label.toLowerCase()}</h3>
            <div className="flex h-56 items-center gap-4">
              <div className="h-full min-w-0 flex-1" role="img" aria-label={`Records by ${first.field.label}`}>
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={first.slices} dataKey="value" nameKey="label" innerRadius="55%" outerRadius="85%" paddingAngle={2} stroke="var(--surface)" strokeWidth={2}>
                      {first.slices.map((s, i) => <Cell key={s.key} fill={colorOf(s, i)} />)}
                    </Pie>
                    <RTooltip {...tip} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <ul className="scroll-thin max-h-full w-40 space-y-1 overflow-y-auto text-[13px]">
                {first.slices.map((s, i) => <li key={s.key} className="flex items-center gap-2"><span className="size-2.5 shrink-0 rounded-sm" style={{ background: colorOf(s, i) }} /><span className="min-w-0 flex-1 truncate">{s.label}</span><span className="tabular-nums text-muted">{s.value}</span></li>)}
              </ul>
            </div>
          </Card>
        )}
        {rest.filter((b) => b.slices.length > 0).map((b) => (
          <Card key={b.field.id} className="p-4">
            <h3 className="mb-3 text-sm font-semibold">By {b.field.label.toLowerCase()}</h3>
            <div className="h-56" role="img" aria-label={`Records by ${b.field.label}`}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={b.slices.slice(0, 10)} layout="vertical" margin={{ top: 4, right: 12, left: 8, bottom: 0 }}>
                  <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" horizontal={false} />
                  <XAxis type="number" tick={tick} tickLine={false} axisLine={false} allowDecimals={false} />
                  <YAxis type="category" dataKey="label" width={92} tick={tick} tickLine={false} axisLine={false} />
                  <RTooltip {...tip} cursor={{ fill: 'var(--subtle)' }} />
                  <Bar dataKey="value" name="Records" radius={[0, 4, 4, 0]}>
                    {b.slices.slice(0, 10).map((s, i) => <Cell key={s.key} fill={colorOf(s, i)} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
        ))}
      </div>
    </div>
  )
}
