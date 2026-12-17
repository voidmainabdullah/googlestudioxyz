import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { Maximize2, Minus, ZoomIn } from 'lucide-react'
import type { ID } from '#/types'
import { cn } from '#/utils/id'
import { edgeCurve, loopCurve, type Pt, type Rect } from './geometry'
import type { CanvasEdge, CanvasGraph, ConnectionCheck, EdgeKind, FieldRef } from './model/types'
import { anchor, edgeSides, fieldCurve, nodeSize, sideArc } from './model/layout'
import { ModuleNode, visibleFields, type NodeConnectState } from './ModuleNode'
import { EDGE_STYLE, ERROR_COLOR, Legend, MiniMap } from './CanvasChrome'

export type SelectionKind = 'node' | 'flow' | 'rel' | 'mapping' | 'calc'
export interface CanvasSelection { kind: SelectionKind; id: string }

export interface CanvasHandle {
  fit: () => void
  zoomIn: () => void
  zoomOut: () => void
  resetZoom: () => void
  centerOn: (id: ID) => void
}

interface Props {
  graph: CanvasGraph
  positions: Record<ID, Pt>
  expanded: Set<ID>
  selection: CanvasSelection | null
  selectedNodes: Set<ID>
  /** search result to highlight: the node, and a field inside it */
  focus: { moduleId: ID; fieldId?: string } | null
  /** global search text: nodes that do not match are dimmed */
  matchIds: Set<ID> | null
  canEdit: boolean
  height: number | string
  checkConnection: (source: FieldRef, target: FieldRef) => ConnectionCheck
  onToggleExpand: (id: ID, value?: boolean) => void
  onSelect: (s: CanvasSelection | null) => void
  onSelectNodes: (ids: Set<ID>) => void
  onConnectFields: (source: FieldRef, target: FieldRef) => void
  onInvalidConnection: (check: ConnectionCheck, source: FieldRef, target: FieldRef) => void
  onMoveNodes: (pos: Record<ID, Pt>) => void
  onOpenModule: (id: ID) => void
  onDeleteSelection?: () => void
}

interface View { x: number; y: number; k: number }
const MIN_K = 0.25
const MAX_K = 1.8
const DRAG_THRESHOLD = 4
const HOVER_EXPAND_MS = 450

interface Connecting {
  source: FieldRef
  mode: 'drag' | 'click'
  pointer: Pt | null
  over?: { ref: FieldRef; check: ConnectionCheck }
}

interface DrawnEdge { e: CanvasEdge; d: string; mid: Pt; count: number; color: string }

const keyOf = (r: FieldRef) => `${r.moduleId}.${r.fieldId}`
const SEL_KIND: Record<EdgeKind, SelectionKind> = { relationship: 'rel', mapping: 'mapping', calculation: 'calc', automation: 'flow' }

export const DataFlowCanvas = forwardRef<CanvasHandle, Props>(function DataFlowCanvas(props, ref) {
  const { graph, positions, expanded, selection, selectedNodes, focus, matchIds, canEdit, height } = props
  const uidBase = useId().replace(/[^a-zA-Z0-9]/g, '')
  const box = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>({ x: 40, y: 30, k: 1 })
  const viewRef = useRef(view)
  viewRef.current = view
  const [vp, setVp] = useState({ w: 800, h: 500 })
  const [fieldQuery, setFieldQuery] = useState<Record<ID, string>>({})
  const [scroll, setScroll] = useState<Record<ID, number>>({})
  const [drag, setDrag] = useState<{ ids: Set<ID>; dx: number; dy: number } | null>(null)
  const [connecting, setConnecting] = useState<Connecting | null>(null)
  const connRef = useRef(connecting)
  connRef.current = connecting
  const [hoverEdge, setHoverEdge] = useState<string | null>(null)
  const [hidden, setHidden] = useState<Set<EdgeKind>>(new Set())
  const [marquee, setMarquee] = useState<{ a: Pt; b: Pt } | null>(null)
  const pan = useRef<{ sx: number; sy: number; vx: number; vy: number; moved: boolean; marquee: boolean } | null>(null)
  const didFit = useRef(false)
  const hoverTimer = useRef<{ id: ID; t: ReturnType<typeof setTimeout> } | null>(null)

  // ---- geometry -----------------------------------------------------------------------------------------------
  const layout = useMemo(() => {
    const rects = new Map<ID, Rect>()
    const rows = new Map<ID, Map<string, number>>()
    for (const n of graph.nodes) {
      const base = positions[n.id] ?? { x: 0, y: 0 }
      const p = drag?.ids.has(n.id) ? { x: Math.max(0, base.x + drag.dx), y: Math.max(0, base.y + drag.dy) } : base
      const vis = visibleFields(n.fields, fieldQuery[n.id] ?? '')
      const s = nodeSize(expanded.has(n.id), vis.length)
      rects.set(n.id, { x: p.x, y: p.y, w: s.w, h: s.h })
      rows.set(n.id, new Map(vis.map((f, i) => [f.id, i])))
    }
    return { rects, rows }
  }, [graph.nodes, positions, drag, fieldQuery, expanded])

  const fieldAnchor = useCallback((r: FieldRef | { moduleId: ID; fieldId?: string }, side: 'in' | 'out'): Pt | null => {
    const rect = layout.rects.get(r.moduleId)
    if (!rect) return null
    const ex = expanded.has(r.moduleId)
    const row = r.fieldId ? layout.rows.get(r.moduleId)?.get(r.fieldId) : undefined
    return anchor(rect, side, { expanded: ex, row: row ?? -1, scrollTop: scroll[r.moduleId] ?? 0 })
  }, [layout, expanded, scroll])

  // ---- view helpers -------------------------------------------------------------------------------------------
  const size = () => {
    const r = box.current?.getBoundingClientRect()
    return { w: r?.width || 800, h: r?.height || 500, left: r?.left ?? 0, top: r?.top ?? 0 }
  }
  const toWorld = (cx: number, cy: number): Pt => {
    const s = size()
    const v = viewRef.current
    return { x: (cx - s.left - v.x) / v.k, y: (cy - s.top - v.y) / v.k }
  }
  const zoomAt = useCallback((cx: number, cy: number, factor: number) => {
    setView((v) => {
      const k = Math.max(MIN_K, Math.min(MAX_K, v.k * factor))
      const f = k / v.k
      return { k, x: cx - (cx - v.x) * f, y: cy - (cy - v.y) * f }
    })
  }, [])
  const fit = useCallback(() => {
    const rs = [...layout.rects.values()]
    if (!rs.length) return
    const minX = Math.min(...rs.map((r) => r.x))
    const minY = Math.min(...rs.map((r) => r.y))
    const maxX = Math.max(...rs.map((r) => r.x + r.w))
    const maxY = Math.max(...rs.map((r) => r.y + r.h))
    const s = size()
    const pad = 56
    // below 40% node text is unreadable: centre the content and let the person pan instead
    const k = Math.max(0.4, Math.min(1.1, (s.w - pad * 2) / Math.max(1, maxX - minX), (s.h - pad * 2) / Math.max(1, maxY - minY)))
    setView({ k, x: (s.w - (maxX - minX) * k) / 2 - minX * k, y: (s.h - (maxY - minY) * k) / 2 - minY * k })
  }, [layout])
  const centerOn = useCallback((id: ID) => {
    const r = layout.rects.get(id)
    if (!r) return
    const s = size()
    setView((v) => {
      const k = Math.max(v.k, 0.8)
      return { k, x: s.w / 2 - (r.x + r.w / 2) * k, y: s.h / 2 - (r.y + Math.min(r.h, 260) / 2) * k }
    })
  }, [layout])
  useImperativeHandle(ref, () => ({
    fit,
    centerOn,
    zoomIn: () => { const s = size(); zoomAt(s.w / 2, s.h / 2, 1.2) },
    zoomOut: () => { const s = size(); zoomAt(s.w / 2, s.h / 2, 1 / 1.2) },
    resetZoom: () => { const s = size(); zoomAt(s.w / 2, s.h / 2, 1 / viewRef.current.k) },
  }), [fit, centerOn, zoomAt])

  useEffect(() => {
    if (didFit.current || !layout.rects.size) return
    didFit.current = true
    const id = requestAnimationFrame(fit)
    return () => cancelAnimationFrame(id)
  }, [layout, fit])

  useEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => { const r = el.getBoundingClientRect(); setVp({ w: r.width || 800, h: r.height || 500 }) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // ctrl / cmd + wheel (and pinch) zooms; a plain wheel keeps scrolling the page
  useEffect(() => {
    const el = box.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? 1.1 : 1 / 1.1)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoomAt])

  // ---- connecting fields --------------------------------------------------------------------------------------
  const clearHover = () => { if (hoverTimer.current) clearTimeout(hoverTimer.current.t); hoverTimer.current = null }
  const cancelConnect = useCallback(() => { clearHover(); setConnecting(null) }, [])

  const hoverNode = useCallback((id: ID | null) => {
    const c = connRef.current
    if (!c) return
    if (hoverTimer.current?.id === id) return
    clearHover()
    if (!id || id === c.source.moduleId || expanded.has(id)) return
    hoverTimer.current = { id, t: setTimeout(() => { hoverTimer.current = null; props.onToggleExpand(id, true) }, HOVER_EXPAND_MS) }
  }, [expanded, props])

  const hoverField = useCallback((moduleId: ID, fieldId: string | null) => {
    setConnecting((c) => {
      if (!c) return c
      if (!fieldId) return c.over?.ref.moduleId === moduleId ? { ...c, over: undefined } : c
      const ref = { moduleId, fieldId }
      if (keyOf(ref) === keyOf(c.source)) return { ...c, over: undefined }
      if (c.over && keyOf(c.over.ref) === keyOf(ref)) return c
      return { ...c, over: { ref, check: props.checkConnection(c.source, ref) } }
    })
  }, [props])

  const complete = useCallback((target: FieldRef) => {
    const c = connRef.current
    clearHover()
    setConnecting(null)
    if (!c || keyOf(c.source) === keyOf(target)) return
    const check = props.checkConnection(c.source, target)
    if (check.ok) props.onConnectFields(c.source, target)
    else props.onInvalidConnection(check, c.source, target)
  }, [props])

  const startRef = useRef<{ sx: number; sy: number; moved: boolean } | null>(null)
  const onHandleDown = useCallback((e: React.PointerEvent, moduleId: ID, fieldId: string) => {
    if (e.button !== 0 || !canEdit) return
    e.stopPropagation()
    e.preventDefault()
    const cur = connRef.current
    if (cur && cur.mode === 'click' && keyOf(cur.source) === `${moduleId}.${fieldId}`) { cancelConnect(); return }
    startRef.current = { sx: e.clientX, sy: e.clientY, moved: false }
    setConnecting({ source: { moduleId, fieldId }, mode: 'drag', pointer: null })
  }, [canEdit, cancelConnect])

  // while connecting, follow the pointer anywhere on the page
  const active = !!connecting
  useEffect(() => {
    if (!active) return
    const elAt = (x: number, y: number) => (typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null)
    const move = (e: PointerEvent) => {
      const s = startRef.current
      if (s && !s.moved && Math.hypot(e.clientX - s.sx, e.clientY - s.sy) >= DRAG_THRESHOLD) s.moved = true
      const pointer = toWorld(e.clientX, e.clientY)
      setConnecting((c) => (c ? { ...c, pointer } : c))
      const el = elAt(e.clientX, e.clientY)
      const row = el?.closest('[data-field-target]')?.getAttribute('data-field-target')
      const nodeId = el?.closest('[data-node-id]')?.getAttribute('data-node-id') ?? null
      if (s?.moved || connRef.current?.mode === 'click') {
        hoverNode(nodeId)
        if (row) { const i = row.indexOf('.'); hoverField(row.slice(0, i), row.slice(i + 1)) }
        else if (el && nodeId) setConnecting((c) => (c?.over ? { ...c, over: undefined } : c))
      }
    }
    const up = (e: PointerEvent) => {
      const s = startRef.current
      startRef.current = null
      if (!s) return
      if (!s.moved) { setConnecting((c) => (c ? { ...c, mode: 'click' } : c)); return }
      const el = elAt(e.clientX, e.clientY)
      const row = el?.closest('[data-field-target]')?.getAttribute('data-field-target')
      const over = row ? { moduleId: row.slice(0, row.indexOf('.')), fieldId: row.slice(row.indexOf('.') + 1) } : connRef.current?.over?.ref
      if (over) complete(over)
      else cancelConnect()
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') cancelConnect() }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('keydown', key) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, hoverNode, hoverField, complete, cancelConnect])

  useEffect(() => () => clearHover(), [])

  // ---- background: pan, or shift-drag to select several modules -------------------------------------------------
  const onBgDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    if ((e.target as Element).closest('[data-node],[data-edge],[data-ui]')) return
    e.currentTarget.setPointerCapture(e.pointerId)
    pan.current = { sx: e.clientX, sy: e.clientY, vx: viewRef.current.x, vy: viewRef.current.y, moved: false, marquee: e.shiftKey }
    if (e.shiftKey) { const p = toWorld(e.clientX, e.clientY); setMarquee({ a: p, b: p }) }
  }
  const onBgMove = (e: React.PointerEvent) => {
    const p = pan.current
    if (!p) return
    const dx = e.clientX - p.sx
    const dy = e.clientY - p.sy
    if (!p.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
    p.moved = true
    if (p.marquee) setMarquee((m) => (m ? { ...m, b: toWorld(e.clientX, e.clientY) } : m))
    else setView((v) => ({ ...v, x: p.vx + dx, y: p.vy + dy }))
  }
  const onBgUp = (e: React.PointerEvent) => {
    const p = pan.current
    if (!p) return
    pan.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    if (p.marquee && marquee) {
      const x1 = Math.min(marquee.a.x, marquee.b.x), x2 = Math.max(marquee.a.x, marquee.b.x)
      const y1 = Math.min(marquee.a.y, marquee.b.y), y2 = Math.max(marquee.a.y, marquee.b.y)
      const ids = new Set([...layout.rects].filter(([, r]) => r.x < x2 && r.x + r.w > x1 && r.y < y2 && r.y + r.h > y1).map(([id]) => id))
      setMarquee(null)
      props.onSelectNodes(ids)
      return
    }
    if (!p.moved) {
      if (connRef.current) cancelConnect()
      props.onSelect(null)
      props.onSelectNodes(new Set())
    }
  }

  // ---- node drag & click --------------------------------------------------------------------------------------
  const nodeDrag = useRef<{ id: ID; ids: Set<ID>; sx: number; sy: number; moved: boolean; additive: boolean; onChrome: boolean } | null>(null)
  const onNodePointerDown = useCallback((e: React.PointerEvent, id: ID) => {
    if (e.button !== 0) return
    const t = e.target as Element
    if (t.closest('[data-handle],input,button')) return
    e.stopPropagation()
    const ids = selectedNodes.has(id) && selectedNodes.size > 1 ? new Set(selectedNodes) : new Set([id])
    nodeDrag.current = { id, ids, sx: e.clientX, sy: e.clientY, moved: false, additive: e.shiftKey || e.metaKey || e.ctrlKey, onChrome: !!t.closest('[data-row],[role="table"]') }
    const move = (ev: PointerEvent) => {
      const d = nodeDrag.current
      if (!d || !canEdit || connRef.current) return
      const dx = ev.clientX - d.sx
      const dy = ev.clientY - d.sy
      if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      d.moved = true
      const k = viewRef.current.k
      setDrag({ ids: d.ids, dx: dx / k, dy: dy / k })
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      const d = nodeDrag.current
      nodeDrag.current = null
      if (!d) return
      if (d.moved && canEdit) {
        setDrag((cur) => {
          if (cur) {
            const out: Record<ID, Pt> = {}
            for (const nid of cur.ids) { const b = positions[nid] ?? { x: 0, y: 0 }; out[nid] = { x: Math.max(0, Math.round(b.x + cur.dx)), y: Math.max(0, Math.round(b.y + cur.dy)) } }
            queueMicrotask(() => props.onMoveNodes(out))
          }
          return null
        })
        return
      }
      if (connRef.current) return
      if (d.additive) {
        const next = new Set(selectedNodes)
        if (next.has(d.id)) next.delete(d.id)
        else next.add(d.id)
        props.onSelectNodes(next)
        return
      }
      props.onSelectNodes(new Set([d.id]))
      props.onSelect({ kind: 'node', id: d.id })
      if (!d.onChrome && !expanded.has(d.id)) props.onToggleExpand(d.id, true)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }, [selectedNodes, canEdit, positions, expanded, props])

  const onNodeKey = useCallback((e: React.KeyboardEvent, id: ID) => {
    if (e.target !== e.currentTarget) return
    const step = e.shiftKey ? 48 : 16
    const mv = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, number[]>)[e.key]
    const p = positions[id] ?? { x: 0, y: 0 }
    if (mv && canEdit) {
      e.preventDefault()
      props.onMoveNodes({ [id]: { x: Math.max(0, p.x + mv[0]), y: Math.max(0, p.y + mv[1]) } })
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      props.onSelect({ kind: 'node', id })
      props.onSelectNodes(new Set([id]))
      props.onToggleExpand(id)
    }
  }, [positions, canEdit, props])

  const onCanvasKey = (e: React.KeyboardEvent) => {
    if ((e.target as Element).closest('input,textarea,select')) return
    if ((e.key === 'Delete' || e.key === 'Backspace') && selection?.kind === 'mapping' && props.onDeleteSelection) { e.preventDefault(); props.onDeleteSelection() }
    if (e.key === 'Escape') { cancelConnect(); props.onSelect(null); props.onSelectNodes(new Set()) }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); props.onSelectNodes(new Set(graph.nodes.map((n) => n.id))) }
  }

  // ---- edges ---------------------------------------------------------------------------------------------------
  const drawn = useMemo(() => {
    const out: DrawnEdge[] = []
    const bundles = new Map<string, DrawnEdge>()
    const pairIdx = new Map<string, number>()
    for (const e of graph.edges) {
      if (hidden.has(e.kind)) continue
      const A = layout.rects.get(e.from.moduleId)
      const B = layout.rects.get(e.to.moduleId)
      if (!A || !B) continue
      const color = e.error ? ERROR_COLOR : EDGE_STYLE[e.kind].color
      let c: { d: string; mid: Pt } | null = null
      if (e.kind === 'automation') {
        const pk = [e.from.moduleId, e.to.moduleId].sort().join('|')
        const i = pairIdx.get(pk) ?? 0
        pairIdx.set(pk, i + 1)
        c = e.from.moduleId === e.to.moduleId ? loopCurve(A, i * 18) : edgeCurve(A, B, (i % 2 ? -1 : 1) * Math.ceil(i / 2) * 14)
      } else if (e.from.moduleId === e.to.moduleId) {
        // same module: only drawn when its rows are visible
        if (!expanded.has(e.from.moduleId)) continue
        if (e.kind === 'relationship') { c = loopCurve(A); }
        else {
          const s = fieldAnchor(e.from, 'out')
          const t = fieldAnchor(e.to, 'out')
          if (!s || !t || s.y === t.y) continue
          c = sideArc(s, t)
        }
      } else {
        const sides = edgeSides(A, B)
        const s = fieldAnchor(e.from, sides.from)
        const t = fieldAnchor(e.to, sides.to)
        if (!s || !t) continue
        c = fieldCurve(s, t, sides.from === 'out' ? 1 : -1, sides.to === 'out' ? 1 : -1)
      }
      // lines that meet both nodes at the same point are bundled into one with a count
      const bundleKey = `${e.kind}|${c.d}`
      const prev = bundles.get(bundleKey)
      if (prev && e.kind !== 'automation') { prev.count++; prev.e = prev.e.error ? prev.e : e.error ? e : prev.e; continue }
      const item: DrawnEdge = { e, d: c.d, mid: c.mid, count: 1, color }
      bundles.set(bundleKey, item)
      out.push(item)
    }
    const rank = (x: DrawnEdge) => ({ relationship: 0, calculation: 1, automation: 2, mapping: 3 })[x.e.kind] + (selection && x.e.refId === selection.id ? 10 : 0) + (hoverEdge === x.e.id ? 5 : 0)
    return out.sort((a, b) => rank(a) - rank(b))
  }, [graph.edges, layout, hidden, expanded, fieldAnchor, selection, hoverEdge])

  const pickEdge = (d: DrawnEdge) => {
    if (d.count > 1) {
      // a bundle stands for several field lines between collapsed modules: open both to show them
      props.onToggleExpand(d.e.from.moduleId, true)
      props.onToggleExpand(d.e.to.moduleId, true)
    }
    props.onSelect({ kind: SEL_KIND[d.e.kind], id: d.e.refId })
  }

  const worldW = Math.max(1600, ...[...layout.rects.values()].map((r) => r.x + r.w + 600))
  const worldH = Math.max(1000, ...[...layout.rects.values()].map((r) => r.y + r.h + 600))
  const markerId = (kind: EdgeKind | 'error' | 'draft', sel = false) => `${uidBase}-${kind}${sel ? '-s' : ''}`
  const pct = Math.round(view.k * 100)

  // focus highlight per node
  const focusFields = useMemo(() => {
    const m = new Map<ID, Set<string>>()
    const add = (r: { moduleId: ID; fieldId?: string }) => { if (r.fieldId) m.set(r.moduleId, new Set([...(m.get(r.moduleId) ?? []), r.fieldId])) }
    if (focus) add(focus)
    if (selection && (selection.kind === 'mapping' || selection.kind === 'calc' || selection.kind === 'rel')) {
      const e = graph.edges.find((x) => x.refId === selection.id)
      if (e) { add(e.from); add(e.to) }
    }
    return m
  }, [focus, selection, graph.edges])
  const EMPTY = useMemo(() => new Set<string>(), [])

  const connectFor = (id: ID): NodeConnectState | null => {
    if (!connecting) return null
    return { sourceKey: keyOf(connecting.source), over: connecting.over && connecting.over.ref.moduleId === id ? { key: keyOf(connecting.over.ref), check: connecting.over.check } : undefined }
  }

  const preview = (() => {
    if (!connecting) return null
    const A = layout.rects.get(connecting.source.moduleId)
    const B = connecting.over ? layout.rects.get(connecting.over.ref.moduleId) : undefined
    const sides = A && B && A !== B ? edgeSides(A, B) : { from: 'out' as const, to: 'in' as const }
    const s = fieldAnchor(connecting.source, sides.from)
    const t = connecting.over ? fieldAnchor(connecting.over.ref, sides.to) : connecting.pointer
    if (!s || !t) return null
    const color = connecting.over ? (connecting.over.check.ok ? '#34a853' : ERROR_COLOR) : 'var(--primary)'
    return { d: fieldCurve(s, t, sides.from === 'out' ? 1 : -1, sides.to === 'out' ? 1 : -1).d, color }
  })()

  const marker = (kind: EdgeKind | 'error' | 'draft', color: string, shape: 'arrow' | 'diamond' | 'dot', sel = false) => (
    <marker key={markerId(kind, sel)} id={markerId(kind, sel)} markerWidth="12" markerHeight="12" refX={shape === 'dot' ? 6 : 10} refY="6" orient="auto" markerUnits="userSpaceOnUse">
      {shape === 'arrow' && <path d="M1,1.5 L11,6 L1,10.5 Z" style={{ fill: color }} />}
      {shape === 'diamond' && <path d="M1,6 L6,2 L11,6 L6,10 Z" style={{ fill: 'var(--surface)', stroke: color, strokeWidth: 1.4 }} />}
      {shape === 'dot' && <circle cx="6" cy="6" r="3.2" style={{ fill: color }} />}
    </marker>
  )

  return (
    <div
      ref={box}
      role="application"
      tabIndex={-1}
      aria-label="Data flow canvas. Click a module to show its fields, drag from a field's right handle onto a field of another module to map it."
      data-connecting={connecting ? connecting.mode : undefined}
      className="relative touch-none overflow-hidden rounded-xl border border-line bg-subtle/40 outline-none select-none"
      style={{
        height,
        cursor: connecting ? 'crosshair' : 'grab',
        backgroundImage: 'radial-gradient(circle, var(--line-strong) 1px, transparent 1.2px)',
        backgroundSize: `${22 * view.k}px ${22 * view.k}px`,
        backgroundPosition: `${view.x}px ${view.y}px`,
      }}
      onPointerDown={onBgDown}
      onPointerMove={onBgMove}
      onPointerUp={onBgUp}
      onPointerCancel={onBgUp}
      onKeyDown={onCanvasKey}
    >
      <div className="absolute top-0 left-0" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`, transformOrigin: '0 0', width: worldW, height: worldH }}>
        <svg width={worldW} height={worldH} className="pointer-events-none absolute top-0 left-0 overflow-visible">
          <defs>
            {(Object.keys(EDGE_STYLE) as EdgeKind[]).map((k) => marker(k, EDGE_STYLE[k].color, EDGE_STYLE[k].marker))}
            {marker('error', ERROR_COLOR, 'arrow')}
          </defs>
          {drawn.map((d) => {
            const st = EDGE_STYLE[d.e.kind]
            const sel = !!selection && selection.id === d.e.refId && SEL_KIND[d.e.kind] === selection.kind
            const hov = hoverEdge === d.e.id
            const zoomedIn = view.k >= 0.7
            const showLabel = sel || hov || d.count > 1 || (zoomedIn && (d.e.kind === 'automation' || (d.e.kind === 'relationship' && view.k >= 0.9)))
            const label = d.count > 1 ? `${d.count} ${st.label.toLowerCase()}s` : d.e.label
            const text = label.length > 30 ? `${label.slice(0, 29)}…` : label
            const tw = text.length * 6.1 + 18
            const animated = d.e.kind === 'automation' && d.e.enabled
            return (
              <g key={d.e.id} data-edge data-edge-kind={d.e.kind} className={cn(!d.e.enabled && 'opacity-50')} role="button" aria-label={`${st.label}: ${d.e.label}${d.e.error ? ' (has problems)' : ''}`}
                onPointerEnter={() => setHoverEdge(d.e.id)} onPointerLeave={() => setHoverEdge((h) => (h === d.e.id ? null : h))}>
                <path d={d.d} fill="none" stroke="transparent" strokeWidth={16} style={{ pointerEvents: 'stroke', cursor: 'pointer' }} onClick={(ev) => { ev.stopPropagation(); pickEdge(d) }} />
                <path
                  d={d.d}
                  fill="none"
                  style={{ stroke: d.color }}
                  strokeWidth={(sel ? 1.5 : hov ? 0.8 : 0) + st.width}
                  strokeOpacity={animated ? 0.35 : d.e.kind === 'relationship' ? 0.85 : 0.9}
                  strokeDasharray={!d.e.enabled && d.e.kind === 'mapping' ? '3 4' : st.dash}
                  strokeLinecap="round"
                  markerEnd={`url(#${markerId(d.e.error ? 'error' : d.e.kind)})`}
                />
                {animated && <path d={d.d} fill="none" style={{ stroke: d.color }} strokeWidth={st.width + (sel ? 1.5 : 0)} strokeLinecap="round" className="flow-line-anim" />}
                {showLabel && (
                  <g transform={`translate(${d.mid.x - tw / 2}, ${d.mid.y - 10})`} style={{ pointerEvents: 'all', cursor: 'pointer' }} onClick={(ev) => { ev.stopPropagation(); pickEdge(d) }}>
                    <rect width={tw} height={20} rx={10} style={{ fill: 'var(--surface)', stroke: d.color }} strokeWidth={sel ? 1.8 : 1} strokeDasharray={st.dash ? '3 3' : undefined} />
                    <text x={tw / 2} y={13.5} textAnchor="middle" fontSize={10.5} fontWeight={500} style={{ fill: 'var(--fg)' }}>{text}</text>
                  </g>
                )}
              </g>
            )
          })}
          {preview && <path d={preview.d} fill="none" style={{ stroke: preview.color }} strokeWidth={2.2} strokeDasharray="6 5" strokeLinecap="round" data-testid="connect-preview" />}
          {marquee && (
            <rect x={Math.min(marquee.a.x, marquee.b.x)} y={Math.min(marquee.a.y, marquee.b.y)} width={Math.abs(marquee.b.x - marquee.a.x)} height={Math.abs(marquee.b.y - marquee.a.y)} style={{ fill: 'var(--primary-soft)', stroke: 'var(--primary)' }} strokeDasharray="4 3" />
          )}
        </svg>

        {graph.nodes.map((n) => {
          const r = layout.rects.get(n.id)!
          return (
            <ModuleNode
              key={n.id}
              node={n}
              x={r.x}
              y={r.y}
              expanded={expanded.has(n.id)}
              selected={selectedNodes.has(n.id) || (selection?.kind === 'node' && selection.id === n.id)}
              dimmed={!!matchIds && !matchIds.has(n.id)}
              canEdit={canEdit}
              dragging={!!drag?.ids.has(n.id)}
              fieldQuery={fieldQuery[n.id] ?? ''}
              scrollTop={scroll[n.id] ?? 0}
              focusFieldIds={focusFields.get(n.id) ?? EMPTY}
              connect={connectFor(n.id)}
              onFieldQuery={(id, q) => { setFieldQuery((s) => ({ ...s, [id]: q })); setScroll((s) => ({ ...s, [id]: 0 })) }}
              onScroll={(id, top) => setScroll((s) => (s[id] === top ? s : { ...s, [id]: top }))}
              onToggle={(id) => props.onToggleExpand(id)}
              onNodePointerDown={onNodePointerDown}
              onNodeKey={onNodeKey}
              onOpen={props.onOpenModule}
              onHandleDown={onHandleDown}
              onPickTarget={(m, f) => complete({ moduleId: m, fieldId: f })}
              onHoverNode={hoverNode}
              onHoverField={hoverField}
            />
          )
        })}
      </div>

      {graph.edges.length === 0 && !connecting && (
        <div className="pointer-events-none absolute inset-x-0 top-4 flex justify-center px-4">
          <div className="max-w-md rounded-xl border border-dashed border-line-strong bg-surface/95 px-4 py-2.5 text-center text-[12px]">
            <strong className="block text-[13px]">Nothing connected yet</strong>
            <span className="text-muted">{canEdit ? 'Click a module to show its fields, then drag from a field’s right handle onto a field of another module.' : 'Connections will appear here as lines between modules.'}</span>
          </div>
        </div>
      )}
      {connecting && (
        <div data-ui className="absolute top-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border border-line bg-surface px-3 py-1 text-[12px] shadow-sm" role="status">
          <span className="size-2 rounded-full bg-primary" />
          {connecting.over ? (connecting.over.check.ok ? 'Release to connect' : connecting.over.check.errors[0]) : connecting.mode === 'click' ? 'Click a field in another module to connect it' : 'Drop on a field of another module'}
          <button type="button" className="ml-1 text-muted hover:text-fg" onClick={cancelConnect}>Cancel</button>
        </div>
      )}

      <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-wrap items-end justify-between gap-2">
        <div className="pointer-events-auto"><Legend hidden={hidden} onToggle={(k) => setHidden((h) => { const n = new Set(h); if (n.has(k)) n.delete(k); else n.add(k); return n })} /></div>
        <div className="pointer-events-auto flex items-end gap-2">
          <div className="hidden sm:block">
            <MiniMap
              rects={graph.nodes.map((n) => ({ id: n.id, r: layout.rects.get(n.id)!, color: n.color, selected: selectedNodes.has(n.id) }))}
              view={view}
              viewport={vp}
              onPan={(c) => setView((v) => ({ ...v, x: vp.w / 2 - c.x * v.k, y: vp.h / 2 - c.y * v.k }))}
            />
          </div>
          <div data-ui className="flex items-center gap-0.5 rounded-lg border border-line bg-surface/95 p-0.5 shadow-sm">
            <ZoomBtn label="Zoom out" onClick={() => { const s = size(); zoomAt(s.w / 2, s.h / 2, 1 / 1.2) }}><Minus size={14} /></ZoomBtn>
            <button type="button" className="w-11 text-center text-[11px] text-muted tabular-nums hover:text-fg" aria-live="polite" title="Reset zoom to 100%" onClick={() => { const s = size(); zoomAt(s.w / 2, s.h / 2, 1 / viewRef.current.k) }}>{pct}%</button>
            <ZoomBtn label="Zoom in" onClick={() => { const s = size(); zoomAt(s.w / 2, s.h / 2, 1.2) }}><ZoomIn size={14} /></ZoomBtn>
            <ZoomBtn label="Fit all modules in view" onClick={fit}><Maximize2 size={14} /></ZoomBtn>
          </div>
        </div>
      </div>
    </div>
  )
})

function ZoomBtn({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" aria-label={label} title={label} onClick={onClick} className="inline-flex size-7 items-center justify-center rounded-md text-muted hover:bg-subtle hover:text-fg">{children}</button>
}
