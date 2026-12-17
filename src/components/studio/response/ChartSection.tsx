import { useId, useState } from 'react'
import { BarChart3, Table2 } from 'lucide-react'
import type { ChartData } from '#/genius/present/contract'
import { cn } from '#/utils/id'

const nf = (n: number) => (Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 1 }) : String(Math.round(n * 100) / 100))

/** Bars as rows: labels stay readable at any width and nothing depends on measuring the container. */
function Bars({ data, caption }: { data: ChartData['data']; caption: string }) {
  const max = Math.max(...data.map((d) => Math.abs(d.value)), 1)
  const total = data.reduce((a, d) => a + d.value, 0)
  return (
    <ul className="space-y-2" aria-label={caption}>
      {data.slice(0, 12).map((d) => (
        <li key={d.label} className="grid grid-cols-[minmax(64px,28%)_1fr_auto] items-center gap-2.5 text-[13px]" title={`${d.label}: ${nf(d.value)}`}>
          <span className="truncate text-fg/80">{d.label}</span>
          <span className="h-2.5 overflow-hidden rounded-full bg-subtle" role="presentation"><span className="block h-full rounded-full bg-link transition-[width] duration-500" style={{ width: `${Math.max(2, (Math.abs(d.value) / max) * 100)}%` }} /></span>
          <span className="tabular-nums text-fg">{nf(d.value)}{total > 0 && d.value >= 0 && <span className="ml-1.5 text-[11px] text-muted">{Math.round((d.value / total) * 100)}%</span>}</span>
        </li>
      ))}
      {data.length > 12 && <li className="text-[12px] text-muted">{data.length - 12} more in the table view</li>}
    </ul>
  )
}

function Line({ data, caption }: { data: ChartData['data']; caption: string }) {
  const W = 320, H = 130, PX = 8, PT = 10, PB = 22
  const min = Math.min(...data.map((d) => d.value)), max = Math.max(...data.map((d) => d.value))
  const span = max - min || 1
  const x = (i: number) => PX + (i * (W - PX * 2)) / (data.length - 1)
  const y = (v: number) => PT + (1 - (v - min) / span) * (H - PT - PB)
  const pts = data.map((d, i) => `${x(i)},${y(d.value)}`)
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="block w-full text-link" role="img" aria-label={caption} preserveAspectRatio="xMidYMid meet">
        {[0, 0.5, 1].map((t) => <line key={t} x1={PX} x2={W - PX} y1={PT + t * (H - PT - PB)} y2={PT + t * (H - PT - PB)} stroke="currentColor" className="text-line" strokeWidth="1" strokeDasharray="3 4" />)}
        <polyline fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" points={pts.join(' ')} />
        {data.map((d, i) => <g key={d.label}><circle cx={x(i)} cy={y(d.value)} r="3.5" fill="currentColor"><title>{`${d.label}: ${nf(d.value)}`}</title></circle><text x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : i === data.length - 1 ? 'end' : 'middle'} className="fill-muted text-[9px]">{d.label}</text></g>)}
      </svg>
      <p className="mt-1 flex justify-between text-[11px] text-muted tabular-nums"><span>Low {nf(min)}</span><span>High {nf(max)}</span></p>
    </div>
  )
}

/** A chart with a real legend and a one-click switch to its data table (also the accessible alternative). Draws only the points it is given. */
export function ChartSection({ chart }: { chart: ChartData }) {
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const id = useId()
  const caption = `${chart.title}: ${chart.data.map((d) => `${d.label} ${nf(d.value)}`).join(', ')}`
  const tab = (v: 'chart' | 'table', Icon: typeof BarChart3, label: string) => (
    <button type="button" aria-pressed={view === v} onClick={() => setView(v)} className={cn('inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-link', view === v ? 'bg-subtle text-fg' : 'text-muted hover:text-fg')}><Icon size={12} aria-hidden="true" />{label}</button>
  )
  return (
    <figure className="min-w-0 rounded-xl border border-line p-3.5" data-testid="chart" aria-labelledby={id}>
      <figcaption className="mb-3 flex items-start justify-between gap-2">
        <span id={id} className="text-[13px] font-medium leading-5">{chart.title}</span>
        <span className="flex shrink-0 rounded-lg border border-line p-0.5" role="group" aria-label="View">{tab('chart', BarChart3, 'Chart')}{tab('table', Table2, 'Table')}</span>
      </figcaption>
      {view === 'chart' ? (chart.kind === 'line' ? <Line data={chart.data} caption={caption} /> : <Bars data={chart.data} caption={caption} />) : (
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`${chart.title} data`}>
          <table className="w-full text-left text-[13px]"><thead><tr className="text-muted"><th scope="col" className="py-1 pr-3 text-[12px] font-semibold">{chart.xLabel ?? 'Label'}</th><th scope="col" className="py-1 text-right text-[12px] font-semibold">{chart.yLabel ?? 'Value'}</th></tr></thead>
            <tbody>{chart.data.map((d) => <tr key={d.label} className="border-t border-line"><td className="py-1.5 pr-3">{d.label}</td><td className="py-1.5 text-right tabular-nums">{nf(d.value)}</td></tr>)}</tbody></table>
        </div>
      )}
      <p className="mt-2 text-[11px] text-muted">{chart.yLabel ?? 'Value'} by {chart.xLabel ?? 'label'}</p>
    </figure>
  )
}
