import { useId, type PointerEvent } from 'react'
import { ArrowUp, Database, Inbox } from 'lucide-react'
import { formatDelta, formatValue, type AdvData, type Fmt } from '#/analytics/metrics'
import { cn } from '#/utils/id'
import { ACC, Cap, Delta, HAIR, Legend, Muted, smoothPath, T2, T3, TickBar, Tip, useSize, useTip } from './bento'

type Of<K extends AdvData['kind']> = Extract<AdvData, { kind: K }>

const fmtC = (v: number | null, f: Fmt) => formatValue(v, f, true)
const big = 'font-extralight leading-none tracking-[-.04em] tabular-nums'
const WHITES = ['rgba(255,255,255,.95)', 'rgba(255,255,255,.62)', 'rgba(255,255,255,.36)', 'rgba(255,255,255,.2)']

function NoData({ data }: { data: Of<'missing'> | Of<'empty'> }) {
  const Ico = data.kind === 'missing' ? Database : Inbox
  return (
    <div role="status" className="flex h-full flex-col items-center justify-center gap-1.5 px-3 text-center">
      <Ico size={18} style={{ color: T2 }} aria-hidden="true" />
      <span className="text-[12.5px] font-medium">{data.kind === 'missing' ? 'No data source yet' : 'Nothing to show yet'}</span>
      <span className="line-clamp-3 text-[11.5px]" style={{ color: T2 }}>{data.message}</span>
    </div>
  )
}

/** pointer x → nearest index over n points spread across [x0, x1] */
const nearest = (e: PointerEvent<SVGElement>, n: number, x0: number, x1: number) => {
  const r = e.currentTarget.getBoundingClientRect()
  const x = e.clientX - r.left
  return Math.max(0, Math.min(n - 1, Math.round(((x - x0) / Math.max(1, x1 - x0)) * (n - 1))))
}

// ---- net-worth style stream ------------------------------------------------------------------------------------

function Stream({ d }: { d: Of<'stream'> }) {
  const { ref, w, h } = useSize<HTMLDivElement>()
  const { tip, show, hide } = useTip()
  const id = useId()
  const n = d.labels.length
  const tots = d.labels.map((_, i) => d.layers.reduce((a, l) => a + (l.values[i] ?? 0), 0))
  const mx = Math.max(1, ...tots)
  const mn = Math.min(...tots)
  const floor = mn - (mx - mn) * 0.9
  const top = 22
  const bot = 22
  const half = Math.max(10, (h - top - bot) / 2)
  const mid = top + half
  const X = (i: number) => (n < 2 ? w / 2 : -20 + (i / (n - 1)) * (w + 40))
  const k = (t: number) => (t > 0 && mx > floor ? (((t - floor) / (mx - floor)) * half * 2) / t / 2 : 0)
  const cum = d.layers.map((_, li) => d.labels.map((__, i) => d.layers.slice(0, li + 1).reduce((a, l) => a + (l.values[i] ?? 0), 0) * k(tots[i])))
  const band = (li: number) => smoothPath(d.labels.map((_, i) => [X(i), mid - cum[li][i]])) + smoothPath(d.labels.map((_, i) => [X(i), mid + cum[li][i]] as [number, number]).reverse(), false) + 'Z'
  const marks = n > 2 ? [...new Set([Math.round((n - 1) * 0.18), Math.round((n - 1) * 0.55), n - 1])] : [n - 1]
  const down = d.delta !== null && d.delta < 0
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div className="flex items-end gap-3">
          <span className={cn(big, 'text-[34px]')}>{formatValue(d.total, d.fmt)}</span>
          <div className="pb-0.5"><Delta text={formatDelta(d.delta)} down={down} /><div><Muted>{d.deltaAbs >= 0 ? '+' : '−'}{formatValue(Math.abs(d.deltaAbs), d.fmt)} {d.caption}</Muted></div></div>
        </div>
        <Legend items={d.layers} />
      </div>
      <div ref={ref} className="relative -mx-3 -mb-3 min-h-0 flex-1">
        {w > 0 && h > 40 && (
          <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="absolute inset-0" role="img" aria-label={`${d.layers.map((l) => l.name).join(', ')} over ${n} periods`}
            onPointerMove={(e) => { const i = nearest(e, n, -20, w + 20); show({ x: e.clientX, y: e.clientY, title: d.labels[i], rows: [...d.layers.map((l) => ({ label: l.name, value: formatValue(l.values[i] ?? 0, d.fmt), color: l.color })), { label: 'Total', value: formatValue(tots[i], d.fmt) }].reverse() }) }}
            onPointerLeave={hide}>
            <defs>
              <linearGradient id={`${id}f`} x1="0" x2="1"><stop offset="0" stopColor="#fff" stopOpacity="0" /><stop offset=".22" stopColor="#fff" stopOpacity="1" /></linearGradient>
              <mask id={`${id}m`}><rect width={w} height={h} fill={`url(#${id}f)`} /></mask>
            </defs>
            <g mask={`url(#${id}m)`}>{[...d.layers.keys()].reverse().map((li) => <path key={li} d={band(li)} fill={d.layers[li].color ?? '#fff'} opacity={0.95} />)}</g>
            {marks.map((i) => {
              const x = Math.min(w - 36, Math.max(36, X(i)))
              return (
                <g key={i}>
                  <line x1={x} x2={x} y1={top - 4} y2={h - bot + 4} stroke="rgba(0,0,0,.55)" strokeWidth={1.5} />
                  <rect x={x - 34} y={top - 14} width={68} height={22} rx={11} fill="#1b1b1b" />
                  <text x={x} y={top + 1} textAnchor="middle" fontSize={11} fontWeight={600} fill="#fff" className="font-mono">{fmtC(tots[i], d.fmt)}</text>
                  <rect x={x - 30} y={h - bot - 8} width={60} height={22} rx={11} fill="#1b1b1b" />
                  <text x={x} y={h - bot + 7} textAnchor="middle" fontSize={10.5} fill="rgba(255,255,255,.7)" className="font-mono">{d.labels[i]}</text>
                </g>
              )
            })}
          </svg>
        )}
      </div>
      <Tip tip={tip} />
    </div>
  )
}

// ---- allocation half gauge ---------------------------------------------------------------------------------------

function Gauge({ d }: { d: Of<'gauge'> }) {
  const ticks = 56
  const P2 = (r: number, a: number) => [r * Math.cos((a * Math.PI) / 180), r * Math.sin((a * Math.PI) / 180)]
  const cuts = d.rows.reduce<number[]>((acc, r) => [...acc, (acc.at(-1) ?? 0) + r.share], [])
  return (
    <div className="flex h-full flex-col">
      {d.chip && <span className="mb-1 inline-flex h-[22px] w-fit items-center rounded-full bg-white/12 px-2.5 font-mono text-[11px] font-semibold">{d.chip}</span>}
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <svg viewBox="-150 -150 300 168" className="h-full max-h-[168px] w-full max-w-[300px]" role="img" aria-label={`${d.center ?? 0}% ${d.centerLabel}`}>
          {Array.from({ length: ticks + 1 }, (_, i) => {
            const f = i / ticks
            const ri = cuts.findIndex((c) => f <= c + 1e-9)
            const row = d.rows[ri < 0 ? d.rows.length - 1 : ri]
            const [x1, y1] = P2(136, 180 + f * 180)
            const [x2, y2] = P2(i % 7 === 0 ? 112 : 118, 180 + f * 180)
            return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke={row?.color ?? '#fff'} strokeOpacity={ri === d.rows.length - 1 && d.rows.length > 2 ? 0.4 : 1} strokeWidth={3.2} strokeLinecap="round" />
          })}
          <text y={-22} textAnchor="middle" fontWeight={200} fontSize={52} fill="#fff" letterSpacing={-2}>{d.center === null ? '—' : Math.round(d.center)}{d.center !== null && <tspan fontSize={17} dy={-24} fill={T2}>%</tspan>}</text>
          <text y={0} textAnchor="middle" fontSize={12} fontWeight={500} fill={T3}>{d.centerLabel}</text>
        </svg>
      </div>
      <div>
        {d.rows.map((r, i) => (
          <div key={r.name} className="flex h-[28px] items-center gap-3" style={i ? { borderTop: '1px solid rgba(255,255,255,.1)' } : undefined}>
            <i className="inline-block size-2 rounded-full" style={{ background: r.color }} />
            <span className="flex-1 truncate text-[13px] font-semibold">{r.name}</span>
            <span className="w-11 text-right font-mono text-[12px]" style={{ color: T3 }}>{Math.round(r.share * 100)}%</span>
            <span className="w-[76px] text-right font-mono text-[13px] tabular-nums">{fmtC(r.value, d.fmt)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

// ---- KPI tiles ---------------------------------------------------------------------------------------------------

function Accent({ d }: { d: Of<'accent'> }) {
  const delta = formatDelta(d.delta)
  return (
    <div className="flex h-full flex-col justify-between">
      <div className="flex items-center justify-between gap-2"><Cap>{d.label}</Cap>{delta && <span className="inline-flex h-[22px] items-center rounded-full bg-black/85 px-2.5 font-mono text-[11px] font-semibold">{delta}</span>}</div>
      <div className="flex items-center gap-2">
        <ArrowUp size={26} strokeWidth={2.6} aria-hidden="true" className={cn(d.delta !== null && d.delta < 0 && 'rotate-180')} />
        <span className={cn(big, 'truncate text-[40px]')}>{fmtC(d.value, d.fmt)}</span>
      </div>
      <Muted className="text-[11.5px]">{d.caption}</Muted>
    </div>
  )
}

function Ticks({ d }: { d: Of<'ticks'> }) {
  return (
    <div className="flex h-full flex-col justify-between">
      <div className="flex items-center justify-between gap-2"><Cap>{d.label}</Cap>{d.fillLabel && d.fill !== null && <Muted>{d.fillLabel} {Math.round(d.fill * 100)}%</Muted>}</div>
      <div className="flex items-baseline justify-between gap-2">
        <span className={cn(big, 'truncate text-[34px]')}>{fmtC(d.value, d.fmt)}</span>
        {d.side && <span className="font-mono text-[20px] font-medium">{d.side.value}<Muted className="text-[12px]"> {d.side.label}</Muted></span>}
      </div>
      {d.fill !== null ? <TickBar fill={d.fill} height={20} count={36} major={6} /> : <span />}
    </div>
  )
}

function List({ d }: { d: Of<'list'> }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2"><Cap>{d.label}</Cap><span className="font-mono text-[12px]" style={{ color: T3 }}>{fmtC(d.total, d.fmt)}</span></div>
      <div className="scroll-thin mt-1.5 min-h-0 flex-1 overflow-y-auto">
        {d.items.map((it, i) => (
          <div key={`${it.name}${i}`} className="flex h-[32px] items-center gap-2.5" style={i ? { borderTop: '1px solid rgba(255,255,255,.08)' } : undefined}>
            <i className="grid size-6 shrink-0 place-items-center rounded-lg bg-white/10 text-[11px] font-semibold not-italic">{it.name.charAt(0).toUpperCase()}</i>
            <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{it.name}</span>
            <span className="font-mono text-[11.5px]" style={{ color: T3 }}>{it.date}</span>
            <span className="w-[62px] text-right font-mono text-[13px] tabular-nums">{fmtC(it.value, d.fmt)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function Goals({ d }: { d: Of<'goals'> }) {
  return (
    <div className="flex h-full flex-col justify-center gap-3">
      {d.goals.map((g) => {
        const f = g.target > 0 ? g.current / g.target : 0
        return (
          <div key={g.name}>
            <div className="flex items-center justify-between text-[13px] font-semibold"><span>{g.name}</span><span className="font-mono font-medium">{Math.round(f * 100)}%<Muted> of {fmtC(g.target, g.fmt)}</Muted></span></div>
            <div className="mt-1.5"><TickBar fill={Math.min(1, f)} /></div>
          </div>
        )
      })}
    </div>
  )
}

// ---- cash-flow mirrored waves ------------------------------------------------------------------------------------

function Flow({ d }: { d: Of<'flow'> }) {
  const { ref, w, h } = useSize<HTMLDivElement>()
  const { tip, show, hide } = useTip()
  const n = d.labels.length
  const L = 44
  const R = w - 20
  const mid = h / 2
  const lab = 14
  const amp = Math.max(8, mid - lab - 6)
  const max = Math.max(1, ...d.top.values, ...d.bottom.values, ...(d.top.previous ?? []), ...(d.bottom.previous ?? []))
  const X = (i: number) => (n < 2 ? (L + R) / 2 : L + (i / (n - 1)) * (R - L))
  const path = (arr: number[], dir: number) => smoothPath(arr.map((v, i) => [X(i), mid + dir * (lab + (v / max) * amp)]))
  const grid = [0, 0.5, 1]
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-start justify-between gap-2">
        <Muted>Net <span className="font-mono" style={{ color: d.net >= 0 ? ACC : '#FFD0E6' }}>{d.net >= 0 ? '+' : '−'}{formatValue(Math.abs(d.net), d.fmt)}</span> a month</Muted>
        <Legend items={[{ name: d.top.name, color: '#fff' }, { name: d.bottom.name, color: '#FFD0E6' }]} className="flex-col items-end gap-0.5" />
      </div>
      <div ref={ref} className="relative min-h-0 flex-1">
        {w > 60 && h > 50 && (
          <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="absolute inset-0" role="img" aria-label={`${d.top.name} above and ${d.bottom.name} below, per month`}
            onPointerMove={(e) => { const i = nearest(e, n, L, R); show({ x: e.clientX, y: e.clientY, title: d.labels[i], rows: [{ label: d.top.name, value: formatValue(d.top.values[i], d.fmt), color: '#fff' }, { label: d.bottom.name, value: formatValue(d.bottom.values[i], d.fmt), color: '#FFD0E6' }, { label: 'Net', value: formatValue(d.top.values[i] - d.bottom.values[i], d.fmt) }] }) }}
            onPointerLeave={hide}>
            {grid.map((g) => {
              const yT = mid - lab - g * amp
              const yB = mid + lab + g * amp
              return (
                <g key={g}>
                  <line x1={L} x2={R} y1={yT} y2={yT} stroke={HAIR} /><line x1={L} x2={R} y1={yB} y2={yB} stroke={HAIR} />
                  <text x={L - 8} y={yT + 3.5} textAnchor="end" fontSize={10} fill={T3} className="font-mono">{g ? fmtC(max * g, d.fmt) : '0'}</text>
                  <text x={L - 8} y={yB + 3.5} textAnchor="end" fontSize={10} fill={T3} className="font-mono">{g ? fmtC(max * g, d.fmt) : '0'}</text>
                </g>
              )
            })}
            {d.labels.map((m, i) => <text key={i} x={X(i)} y={mid + 4} textAnchor="middle" fontSize={10.5} fontWeight={500} fill="rgba(255,255,255,.75)" className="font-mono">{n > 8 && i % 2 ? '' : m}</text>)}
            {d.top.previous && <path d={path(d.top.previous, -1)} fill="none" stroke="#fff" strokeOpacity={0.35} strokeWidth={1.6} strokeLinecap="round" />}
            {d.bottom.previous && <path d={path(d.bottom.previous, 1)} fill="none" stroke="#FFD0E6" strokeOpacity={0.35} strokeWidth={1.6} strokeLinecap="round" />}
            <path d={path(d.top.values, -1)} fill="none" stroke="#fff" strokeWidth={2.4} strokeLinecap="round" />
            <path d={path(d.bottom.values, 1)} fill="none" stroke="#FFD0E6" strokeWidth={2.4} strokeLinecap="round" />
          </svg>
        )}
      </div>
      <Tip tip={tip} />
    </div>
  )
}

// ---- asset panel (crypto card) -----------------------------------------------------------------------------------

function Spark({ values, up }: { values: number[]; up: boolean }) {
  const id = useId()
  const W = 84
  const H = 28
  if (values.length < 2) return <svg width={W} height={H} aria-hidden="true" />
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  const pad = (hi - lo) * 0.15 || 1
  const Y = (v: number) => H - 3 - ((v - lo + pad) / (hi - lo + 2 * pad)) * (H - 6)
  const P = values.map((v, i) => [2 + (i / (values.length - 1)) * (W - 6), Y(v)] as [number, number])
  const e = P[P.length - 1]
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" className="shrink-0">
      <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#fff" stopOpacity=".16" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient></defs>
      <path d={`${smoothPath(P)}L${e[0]},${H}L${P[0][0]},${H}Z`} fill={`url(#${id})`} />
      <path d={smoothPath(P)} fill="none" stroke="#fff" strokeWidth={1.5} strokeLinecap="round" />
      <circle cx={e[0]} cy={e[1]} r={3} fill={up ? ACC : '#fff'} stroke="rgba(0,0,0,.35)" />
    </svg>
  )
}

function Assets({ d }: { d: Of<'assets'> }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-end justify-between gap-2">
        <span className={cn(big, 'text-[34px]')}>{d.total.toLocaleString()}</span>
        <span className="pb-0.5"><Delta text={`+${d.recent}`} /><Muted> 24h</Muted></span>
      </div>
      <div className="mt-3 flex h-1.5 gap-[3px]">{d.segments.map((s, i) => <div key={s.name} className="rounded-[3px]" style={{ flex: `0 0 calc(${s.share * 100}% - 2px)`, background: WHITES[i] }} />)}</div>
      <div className="mt-1.5 flex gap-[3px]">{d.segments.map((s) => <span key={s.name} className="truncate font-mono text-[11px]" style={{ flex: `0 0 calc(${s.share * 100}% - 2px)`, color: T3 }}>{Math.round(s.share * 100)}%</span>)}</div>
      <div className="mt-auto">
        {d.segments.map((s, i) => (
          <div key={s.name} className="flex h-[46px] items-center gap-2" style={i ? { borderTop: '1px solid rgba(255,255,255,.1)' } : undefined}>
            <div className="min-w-0 flex-1"><div className="truncate text-[13px] font-semibold">{s.name}</div><div className="font-mono text-[11px]" style={{ color: T3 }}>new · 7d</div></div>
            <Spark values={s.spark} up={(s.change ?? 0) >= 0} />
            <div className="w-[64px] text-right"><div className="font-mono text-[13px] tabular-nums">{s.count.toLocaleString()}</div><div className="font-mono text-[11px]" style={{ color: (s.change ?? 0) > 0 ? ACC : T3 }}>{formatDelta(s.change) ?? '—'}</div></div>
          </div>
        ))}
      </div>
    </div>
  )
}

// ---- capsule columns ---------------------------------------------------------------------------------------------

function Volume({ d }: { d: Of<'volume'> }) {
  const { ref, w, h } = useSize<HTMLDivElement>()
  const { tip, show, hide } = useTip()
  const n = d.values.length
  const max = Math.max(1, ...d.values)
  const pb = 16
  const bw = Math.max(8, Math.min(22, (w - 10) / n - 6))
  const gap = n > 1 ? (w - bw * n) / (n - 1) : 0
  const Y = (x: number) => (h - pb) * (1 - x / max)
  return (
    <div className="flex h-full flex-col">
      <div><span className={cn(big, 'text-[30px]')}>{d.total.toLocaleString()}</span></div>
      <div className="mt-1 flex gap-2"><Delta text={formatDelta(d.delta)} down={(d.delta ?? 0) < 0} /><Muted>last 7 days</Muted></div>
      <div ref={ref} className="relative mt-2 min-h-0 flex-1">
        {w > 40 && h > 30 && (
          <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="absolute inset-0" role="img" aria-label={`Activity per day: ${d.labels.map((l, i) => `${l} ${d.values[i]}`).join(', ')}`}>
            {d.values.map((v, i) => {
              const x = i * (bw + gap)
              const today = i === n - 1
              return (
                <g key={i} onPointerMove={(e) => show({ x: e.clientX, y: e.clientY, title: d.labels[i], rows: [{ label: 'Records created', value: String(d.created[i] ?? 0), color: today ? ACC : '#fff' }, { label: 'All activity', value: String(v) }] })} onPointerLeave={hide}>
                  <rect x={x} y={0} width={bw} height={h - pb} rx={bw / 2} fill="rgba(0,0,0,.28)" />
                  {v > 0 && <rect x={x} y={Y(v)} width={bw} height={h - pb - Y(v)} rx={bw / 2} fill={today ? ACC : '#fff'} opacity={0.45} />}
                  {(d.created[i] ?? 0) > 0 && <rect x={x} y={Y(d.created[i])} width={bw} height={h - pb - Y(d.created[i])} rx={bw / 2} fill={today ? ACC : '#fff'} />}
                  <text x={x + bw / 2} y={h - 3} textAnchor="middle" fontSize={10} fill={today ? '#fff' : T3} className="font-mono">{d.labels[i]}</text>
                </g>
              )
            })}
          </svg>
        )}
      </div>
      <Tip tip={tip} />
    </div>
  )
}

// ---- stat, bars, series ------------------------------------------------------------------------------------------

function Stat({ d }: { d: Of<'stat'> }) {
  const delta = formatDelta(d.delta, d.deltaUnit)
  const spark = d.spark && d.spark.length > 1 ? d.spark : null
  return (
    <div className="flex h-full flex-col justify-between gap-1">
      <div className="flex items-end justify-between gap-2">
        <span className={cn(big, 'truncate text-[34px]')}>{formatValue(d.value, d.fmt)}</span>
        {spark && <Spark values={spark} up={(d.delta ?? 0) >= 0} />}
      </div>
      <div className="flex flex-wrap items-center gap-x-2"><Delta text={delta} down={(d.delta ?? 0) < 0} /><Muted className="truncate">{d.caption}</Muted></div>
      {d.extra && d.extra.length > 0 && (
        <div className="flex flex-wrap gap-x-4 gap-y-0.5">{d.extra.map((x) => <span key={x.label} className="text-[12px]"><span style={{ color: T3 }}>{x.label} </span><b className="font-mono font-medium">{x.value}</b></span>)}</div>
      )}
    </div>
  )
}

function Donut({ items, fmt }: { items: Of<'bars'>['items']; fmt: Fmt }) {
  const total = items.reduce((a, p) => a + p.value, 0) || 1
  const C = 2 * Math.PI * 42
  let off = 0
  return (
    <div className="flex h-full min-h-0 items-center gap-4">
      <svg viewBox="0 0 100 100" className="h-full max-h-[150px] shrink-0" role="img" aria-label={items.map((p) => `${p.name} ${formatValue(p.value, fmt)}`).join(', ')}>
        <circle cx={50} cy={50} r={42} fill="none" stroke="rgba(0,0,0,.25)" strokeWidth={11} />
        {items.map((p, i) => {
          const len = (p.value / total) * C
          const el = <circle key={p.name} cx={50} cy={50} r={42} fill="none" stroke={p.color ?? WHITES[i % WHITES.length]} strokeWidth={11} strokeDasharray={`${Math.max(0, len - 1.5)} ${C}`} strokeDashoffset={-off} transform="rotate(-90 50 50)" />
          off += len
          return el
        })}
      </svg>
      <div className="scroll-thin min-w-0 flex-1 space-y-1 overflow-y-auto">
        {items.map((p, i) => <div key={p.name} className="flex items-center gap-2 text-[12.5px]"><i className="inline-block size-2 shrink-0 rounded-full" style={{ background: p.color ?? WHITES[i % WHITES.length] }} /><span className="min-w-0 flex-1 truncate font-medium">{p.name}</span><span className="font-mono tabular-nums" style={{ color: T2 }}>{fmtC(p.value, fmt)}</span></div>)}
      </div>
    </div>
  )
}

function Bars({ d }: { d: Of<'bars'> }) {
  const max = Math.max(1, ...d.items.map((p) => p.value))
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-end justify-between gap-2">
        {d.headline ? <div className="min-w-0"><span className={cn(big, 'text-[30px]')}>{d.headline.value}</span> <Muted>{d.headline.label}</Muted></div> : <span />}
        <Muted className="shrink-0">{d.caption}</Muted>
      </div>
      <div className="mt-2 min-h-0 flex-1">
        {d.chart === 'donut' ? <Donut items={d.items} fmt={d.fmt} /> : (
          <div className="scroll-thin h-full space-y-2 overflow-y-auto pr-1">
            {d.items.map((p, i) => (
              <div key={p.name}>
                <div className="mb-0.5 flex justify-between gap-2 text-[12px]"><span className="truncate font-medium">{p.name}</span><span className="font-mono tabular-nums" style={{ color: T2 }}>{formatValue(p.value, d.fmt)}</span></div>
                <div className="h-2 overflow-hidden rounded-full bg-black/25"><div className="h-full rounded-full" style={{ width: `${Math.max(2, (p.value / max) * 100)}%`, background: p.color ?? (i === 0 ? ACC : '#fff') }} /></div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function SeriesChart({ d }: { d: Of<'series'> }) {
  const { ref, w, h } = useSize<HTMLDivElement>()
  const { tip, show, hide } = useTip()
  const id = useId()
  const n = d.labels.length
  const L = 40
  const R = w - 4
  const T = 6
  const B = h - 16
  const totals = d.labels.map((_, i) => d.series.reduce((a, s) => a + (s.values[i] ?? 0), 0))
  const max = Math.max(1, ...(d.stacked ? totals : d.series.flatMap((s) => s.values)))
  const Y = (v: number) => B - (v / max) * (B - T)
  const X = (i: number) => (n < 2 ? (L + R) / 2 : L + (i / (n - 1)) * (R - L))
  const slot = (R - L) / Math.max(1, n)
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((R - L) / 46))))
  const colors = d.series.map((s, i) => s.color ?? WHITES[i % WHITES.length])
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-1">
        {d.headline ? <div className="min-w-0"><span className={cn(big, 'text-[30px]')}>{d.headline.value}</span> <Muted>{d.headline.label}</Muted></div> : <Muted>{d.caption}</Muted>}
        {d.series.length > 1 ? <Legend items={d.series.map((s, i) => ({ name: s.name, color: colors[i] }))} /> : d.headline && <Muted>{d.caption}</Muted>}
      </div>
      <div ref={ref} className="relative mt-1 min-h-0 flex-1">
        {w > 60 && h > 40 && (
          <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="absolute inset-0" role="img" aria-label={`${d.series.map((s) => s.name).join(', ')} over ${n} periods`}
            onPointerMove={(e) => { const i = d.chart === 'bar' ? Math.max(0, Math.min(n - 1, Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - L) / slot))) : nearest(e, n, L, R); show({ x: e.clientX, y: e.clientY, title: d.labels[i], rows: d.series.map((s, k) => ({ label: s.name, value: formatValue(s.values[i] ?? 0, d.fmt), color: colors[k] })) }) }}
            onPointerLeave={hide}>
            {[0, 0.5, 1].map((g) => <g key={g}><line x1={L} x2={R} y1={Y(max * g)} y2={Y(max * g)} stroke={HAIR} /><text x={L - 6} y={Y(max * g) + 3.5} textAnchor="end" fontSize={10} fill={T3} className="font-mono">{fmtC(max * g, d.fmt)}</text></g>)}
            {d.labels.map((l, i) => (i % every === 0 ? <text key={i} x={d.chart === 'bar' ? L + slot * (i + 0.5) : X(i)} y={h - 3} textAnchor="middle" fontSize={10} fill={T3} className="font-mono">{l}</text> : null))}
            {d.chart === 'bar'
              ? d.labels.map((_, i) => {
                  const bw = Math.max(2, Math.min(22, slot * (d.stacked || d.series.length === 1 ? 0.6 : 0.8)))
                  let acc = 0
                  return d.series.map((s, k) => {
                    const v = s.values[i] ?? 0
                    const x = d.stacked || d.series.length === 1 ? L + slot * (i + 0.5) - bw / 2 : L + slot * (i + 0.5) - bw / 2 + (k * bw) / d.series.length
                    const width = d.stacked || d.series.length === 1 ? bw : bw / d.series.length - 1
                    const y0 = d.stacked ? Y(acc) : B
                    if (d.stacked) acc += v
                    const y1 = d.stacked ? Y(acc) : Y(v)
                    return v > 0 ? <rect key={`${i}-${k}`} x={x} y={y1} width={Math.max(1, width)} height={Math.max(0, y0 - y1)} rx={Math.min(4, width / 2)} fill={colors[k]} /> : null
                  })
                })
              : d.series.map((s, k) => {
                  const P = s.values.map((v, i) => [X(i), Y(v)] as [number, number])
                  return (
                    <g key={s.name}>
                      {d.chart === 'area' && <><defs><linearGradient id={`${id}${k}`} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={colors[k]} stopOpacity=".28" /><stop offset="1" stopColor={colors[k]} stopOpacity="0" /></linearGradient></defs><path d={`${smoothPath(P)}L${X(n - 1)},${B}L${X(0)},${B}Z`} fill={`url(#${id}${k})`} /></>}
                      <path d={smoothPath(P)} fill="none" stroke={colors[k]} strokeWidth={2.2} strokeLinecap="round" />
                    </g>
                  )
                })}
          </svg>
        )}
      </div>
      <Tip tip={tip} />
    </div>
  )
}

/** renders any Advanced Analytics result; white text on the bento card behind it */
export function AdvancedBody({ data }: { data: AdvData }) {
  switch (data.kind) {
    case 'missing':
    case 'empty': return <NoData data={data} />
    case 'stream': return <Stream d={data} />
    case 'gauge': return <Gauge d={data} />
    case 'accent': return <Accent d={data} />
    case 'ticks': return <Ticks d={data} />
    case 'list': return <List d={data} />
    case 'goals': return <Goals d={data} />
    case 'flow': return <Flow d={data} />
    case 'assets': return <Assets d={data} />
    case 'volume': return <Volume d={data} />
    case 'stat': return <Stat d={data} />
    case 'bars': return <Bars d={data} />
    case 'series': return <SeriesChart d={data} />
  }
}
