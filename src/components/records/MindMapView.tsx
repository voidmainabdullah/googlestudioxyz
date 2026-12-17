import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronsDownUp, ChevronsUpDown, Maximize2, ZoomIn, ZoomOut } from 'lucide-react'
import { buildMindTree, layoutMindMap, statusField, type MindNode } from '#/services/viewData'
import { EmptyState } from '#/components/ui/misc'
import { Icon } from '#/components/ui/Icon'
import { cn } from '#/utils/id'
import type { ViewProps } from './viewTypes'

const NODE_W = 190
const NODE_H = 28
const COL_W = 236
const ROW_H = 36
const MIN_Z = 0.25
const MAX_Z = 2

/** Mind map: the module is the root, the grouping field's values are branches, records are leaves. Collapsible, pannable, zoomable. */
export function MindMapView({ module, records, config, ctx, onOpen }: ViewProps) {
  const groupId = config.groupBy ?? statusField(module)?.id
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [showAll, setShowAll] = useState<Set<string>>(new Set())
  const [view, setView] = useState({ x: 24, y: 24, z: 1 })
  const box = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null)

  const tree = useMemo(() => buildMindTree(module, records, groupId, ctx, showAll), [module, records, groupId, ctx, showAll])
  const layout = useMemo(() => layoutMindMap(tree, collapsed, COL_W, ROW_H, NODE_W), [tree, collapsed])
  const pos = useMemo(() => new Map(layout.nodes.map((n) => [n.node.id, n])), [layout])

  const fit = useCallback(() => {
    const el = box.current
    if (!el) return
    const z = Math.min(1, Math.max(MIN_Z, Math.min((el.clientWidth - 48) / layout.width, (el.clientHeight - 48) / (layout.height + NODE_H))))
    setView({ z, x: 24, y: Math.max(24, (el.clientHeight - (layout.height + NODE_H) * z) / 2) })
  }, [layout.width, layout.height])
  // fit the map once, when it first has something to show
  const fitted = useRef(false)
  useEffect(() => {
    if (!fitted.current && records.length) { fitted.current = true; fit() }
  }, [records.length, fit])

  const zoomAt = useCallback((factor: number, cx?: number, cy?: number) => {
    setView((v) => {
      const el = box.current
      const px = cx ?? (el ? el.clientWidth / 2 : 0)
      const py = cy ?? (el ? el.clientHeight / 2 : 0)
      const z = Math.min(MAX_Z, Math.max(MIN_Z, v.z * factor))
      const k = z / v.z
      return { z, x: px - (px - v.x) * k, y: py - (py - v.y) * k }
    })
  }, [])

  // ctrl / cmd + wheel (or a trackpad pinch) zooms; plain wheel keeps scrolling the page
  useEffect(() => {
    const el = box.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoomAt])

  if (!records.length) return <EmptyState icon="Network" title="Nothing to map yet" description={`Add ${module.name.toLowerCase()} records and they appear as branches grouped by ${groupId ? (module.fields.find((f) => f.id === groupId)?.label ?? 'a field').toLowerCase() : 'record'}.`} />

  const toggle = (n: MindNode) => setCollapsed((s) => { const x = new Set(s); x.has(n.id) ? x.delete(n.id) : x.add(n.id); return x })
  const click = (n: MindNode) => {
    if (drag.current?.moved) return
    if (n.kind === 'leaf' && n.recordId) onOpen(n.recordId)
    else if (n.kind === 'more') setShowAll((s) => new Set(s).add(n.id.replace(/:more$/, '')))
    else toggle(n)
  }
  const branchIds = tree.children.filter((c) => c.children.length).map((c) => c.id)

  return (
    <div className="rounded-xl border border-line bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2 text-[13px] text-muted">
        <span>{records.length} record{records.length === 1 ? '' : 's'}{groupId ? ` · branches by ${module.fields.find((f) => f.id === groupId)?.label}` : ''} · drag to pan, Ctrl + scroll to zoom</span>
        <div className="flex items-center gap-1">
          <Tool label="Collapse all branches" onClick={() => setCollapsed(new Set(branchIds))}><ChevronsDownUp size={15} /></Tool>
          <Tool label="Expand all branches" onClick={() => setCollapsed(new Set())}><ChevronsUpDown size={15} /></Tool>
          <Tool label="Zoom out" onClick={() => zoomAt(1 / 1.2)}><ZoomOut size={15} /></Tool>
          <span className="w-10 text-center text-xs tabular-nums">{Math.round(view.z * 100)}%</span>
          <Tool label="Zoom in" onClick={() => zoomAt(1.2)}><ZoomIn size={15} /></Tool>
          <Tool label="Fit to screen" onClick={fit}><Maximize2 size={14} /></Tool>
        </div>
      </div>
      <div
        ref={box}
        className="relative h-[min(70vh,640px)] min-h-[360px] cursor-grab touch-none overflow-hidden rounded-b-xl bg-app active:cursor-grabbing"
        onPointerDown={(e) => {
          if (e.button !== 0) return
          drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d) return
          const dx = e.clientX - d.x
          const dy = e.clientY - d.y
          if (!d.moved && Math.hypot(dx, dy) < 4) return
          d.moved = true
          setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }))
        }}
        onPointerUp={() => { setTimeout(() => { drag.current = null }, 0) }}
        onPointerLeave={() => { if (drag.current) setTimeout(() => { drag.current = null }, 0) }}
      >
        <div className="absolute top-0 left-0 origin-top-left" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})`, width: layout.width, height: layout.height + NODE_H }}>
          <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={layout.width} height={layout.height + NODE_H} aria-hidden>
            {layout.edges.map((e) => {
              const a = pos.get(e.from)!
              const b = pos.get(e.to)!
              const x1 = a.x + NODE_W
              const y1 = a.y + NODE_H / 2
              const x2 = b.x
              const y2 = b.y + NODE_H / 2
              const mx = (x1 + x2) / 2
              return <path key={e.to} d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`} fill="none" stroke="var(--line-strong)" strokeWidth={1.5} />
            })}
          </svg>
          {layout.nodes.map(({ node, x, y, collapsed: isCollapsed }) => (
            <button
              key={node.id}
              type="button"
              onClick={() => click(node)}
              aria-expanded={node.kind === 'leaf' || node.kind === 'more' ? undefined : !isCollapsed}
              title={node.kind === 'leaf' ? `Open ${node.label}` : node.kind === 'more' ? 'Show all' : `${node.label} · ${node.count}`}
              className={cn(
                'absolute flex items-center gap-1.5 rounded-lg border px-2 text-left text-[12px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary',
                node.kind === 'root' && 'border-primary bg-primary-soft font-semibold text-fg',
                node.kind === 'branch' && 'border-line-strong bg-surface font-medium text-fg hover:bg-subtle',
                node.kind === 'leaf' && 'border-line bg-surface text-fg hover:border-primary',
                node.kind === 'more' && 'border-dashed border-line bg-transparent text-link hover:bg-subtle',
              )}
              style={{ left: x, top: y, width: NODE_W, height: NODE_H }}
            >
              {node.kind === 'root' && <Icon name={module.icon} size={13} />}
              {node.kind === 'branch' && <span className="size-2 shrink-0 rounded-full" style={{ background: node.color ?? 'var(--muted-2)' }} />}
              <span className="min-w-0 flex-1 truncate">{node.label}</span>
              {(node.kind === 'root' || node.kind === 'branch') && <span className="shrink-0 rounded-full bg-subtle px-1.5 text-[10px] text-muted">{isCollapsed ? '+' : ''}{node.count}</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

function Tool({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" aria-label={label} title={label} onClick={onClick} className="rounded-lg p-1.5 text-muted hover:bg-subtle hover:text-fg focus-visible:outline-2 focus-visible:outline-primary">{children}</button>
}
