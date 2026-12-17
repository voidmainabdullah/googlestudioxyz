import { useRef } from 'react'
import type { EdgeKind } from './model/types'
import type { Rect } from './geometry'

export const EDGE_STYLE: Record<EdgeKind, { label: string; color: string; dash?: string; width: number; marker: 'arrow' | 'diamond' | 'dot' }> = {
  relationship: { label: 'Relationship', color: 'var(--muted)', dash: '6 4', width: 1.6, marker: 'diamond' },
  mapping: { label: 'Field mapping', color: 'var(--primary)', width: 2, marker: 'arrow' },
  calculation: { label: 'Calculation', color: '#f9ab00', dash: '2 4', width: 1.8, marker: 'dot' },
  automation: { label: 'Automation', color: '#34a853', width: 2.6, marker: 'arrow' },
}
export const ERROR_COLOR = '#ea4335'
export const EDGE_KINDS: EdgeKind[] = ['relationship', 'mapping', 'calculation', 'automation']

export function Legend({ hidden, onToggle }: { hidden: Set<EdgeKind>; onToggle: (k: EdgeKind) => void }) {
  return (
    <div data-ui role="group" aria-label="Line types" className="flex flex-wrap items-center gap-1 rounded-lg border border-line bg-surface/95 p-1 text-[11px] text-muted shadow-sm">
      {EDGE_KINDS.map((k) => {
        const s = EDGE_STYLE[k]
        const off = hidden.has(k)
        return (
          <button key={k} type="button" aria-pressed={!off} aria-label={s.label} title={`${off ? 'Show' : 'Hide'} ${s.label.toLowerCase()} lines`} onClick={() => onToggle(k)}
            className={`inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 hover:bg-subtle ${off ? 'opacity-40 line-through' : 'text-fg'}`}>
            <svg width="18" height="8" aria-hidden><line x1="1" y1="4" x2="17" y2="4" style={{ stroke: s.color }} strokeWidth={s.width} strokeDasharray={s.dash} strokeLinecap="round" /></svg>
            <span className="hidden sm:inline">{s.label}</span>
          </button>
        )
      })}
    </div>
  )
}

const MM_W = 168
const MM_H = 108

/** Overview of every node with the visible area; click or drag on it to move the view. */
export function MiniMap({ rects, view, viewport, onPan }: { rects: { id: string; r: Rect; color: string; selected: boolean }[]; view: { x: number; y: number; k: number }; viewport: { w: number; h: number }; onPan: (worldCenter: { x: number; y: number }) => void }) {
  const dragging = useRef(false)
  if (!rects.length) return null
  const vx = -view.x / view.k
  const vy = -view.y / view.k
  const vw = viewport.w / view.k
  const vh = viewport.h / view.k
  const minX = Math.min(vx, ...rects.map((n) => n.r.x)) - 40
  const minY = Math.min(vy, ...rects.map((n) => n.r.y)) - 40
  const maxX = Math.max(vx + vw, ...rects.map((n) => n.r.x + n.r.w)) + 40
  const maxY = Math.max(vy + vh, ...rects.map((n) => n.r.y + n.r.h)) + 40
  const s = Math.min(MM_W / (maxX - minX), MM_H / (maxY - minY))
  const ox = (MM_W - (maxX - minX) * s) / 2
  const oy = (MM_H - (maxY - minY) * s) / 2
  const toWorld = (e: React.PointerEvent<SVGSVGElement>) => {
    const b = e.currentTarget.getBoundingClientRect()
    return { x: (e.clientX - b.left - ox) / s + minX, y: (e.clientY - b.top - oy) / s + minY }
  }
  return (
    <svg
      data-ui
      width={MM_W}
      height={MM_H}
      role="img"
      aria-label="Minimap. Click to move the view."
      className="cursor-pointer rounded-lg border border-line bg-surface/95 shadow-sm"
      onPointerDown={(e) => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); onPan(toWorld(e)) }}
      onPointerMove={(e) => { if (dragging.current) onPan(toWorld(e)) }}
      onPointerUp={(e) => { dragging.current = false; if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId) }}
    >
      {rects.map((n) => (
        <rect key={n.id} x={ox + (n.r.x - minX) * s} y={oy + (n.r.y - minY) * s} width={Math.max(3, n.r.w * s)} height={Math.max(2, n.r.h * s)} rx={2} fill={n.selected ? 'var(--primary)' : n.color || 'var(--line-strong)'} opacity={n.selected ? 0.9 : 0.55} />
      ))}
      <rect x={ox + (vx - minX) * s} y={oy + (vy - minY) * s} width={vw * s} height={vh * s} fill="var(--primary)" fillOpacity={0.06} stroke="var(--primary)" strokeWidth={1.2} rx={2} />
    </svg>
  )
}
