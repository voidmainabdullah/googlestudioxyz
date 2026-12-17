import type { Pt, Rect } from '../geometry'

/** Node geometry shared by the canvas (edge anchors, hit boxes, minimap) and the node component (CSS sizes). */
export const COMPACT_W = 248
export const COMPACT_H = 104
export const EXPANDED_W = 320
export const HEAD_H = 56
export const SEARCH_H = 38
export const THEAD_H = 24
export const ROW_H = 28
export const MAX_ROWS = 8
export const FOOT_H = 8
export const HANDLE_INSET = 8

export function nodeSize(expanded: boolean, visibleRows: number): { w: number; h: number } {
  if (!expanded) return { w: COMPACT_W, h: COMPACT_H }
  const rows = Math.max(1, Math.min(MAX_ROWS, visibleRows))
  return { w: EXPANDED_W, h: HEAD_H + SEARCH_H + THEAD_H + rows * ROW_H + FOOT_H }
}

export const tableTop = (r: Rect) => r.y + HEAD_H + SEARCH_H + THEAD_H

/**
 * Where an edge meets a node. On an expanded node a field edge meets its row (clamped to the visible part of the scrolled
 * table); a collapsed node, a module-level edge or a field hidden by the node's search meets the middle of the header.
 */
export function anchor(r: Rect, side: 'in' | 'out', opts: { expanded: boolean; row?: number; scrollTop?: number }): Pt {
  const x = side === 'out' ? r.x + r.w : r.x
  if (!opts.expanded || opts.row === undefined || opts.row < 0) return { x, y: opts.expanded ? r.y + HEAD_H / 2 : r.y + r.h / 2 }
  const top = tableTop(r)
  const bottom = r.y + r.h - FOOT_H
  const y = top + opts.row * ROW_H - (opts.scrollTop ?? 0) + ROW_H / 2
  // row handles sit just inside the border (the scrolling table would clip them outside it)
  return { x: x + (side === 'out' ? -HANDLE_INSET : HANDLE_INSET), y: Math.max(top + 4, Math.min(bottom - 4, y)) }
}

/**
 * Which sides of two nodes a line should use: left to right when the target is to the right, mirrored when it is to the
 * left, and both right sides (a C-shaped arc) when the nodes overlap horizontally, e.g. stacked in one column.
 */
export function edgeSides(a: Rect, b: Rect): { from: 'in' | 'out'; to: 'in' | 'out' } {
  if (b.x >= a.x + a.w + 24) return { from: 'out', to: 'in' }
  if (b.x + b.w + 24 <= a.x) return { from: 'in', to: 'out' }
  return { from: 'out', to: 'out' }
}

/**
 * A field-to-field line. `sDir` / `tDir` are the outward directions of the sides it leaves and enters (+1 right, -1 left);
 * the default is out of the right side into the left side, swinging wide when the target sits behind.
 */
export function fieldCurve(s: Pt, t: Pt, sDir: 1 | -1 = 1, tDir: 1 | -1 = -1): { d: string; mid: Pt } {
  const dx = (t.x - s.x) * sDir
  const d = sDir === tDir ? Math.max(48, Math.abs(t.x - s.x) + 48) * 0.6 + 24 : dx > 0 ? Math.max(50, dx / 2) : Math.max(110, Math.abs(dx) / 2 + 60)
  const c1 = { x: s.x + sDir * d, y: s.y }
  const c2 = { x: t.x + tDir * d, y: t.y }
  const mid = { x: 0.125 * s.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * t.x, y: 0.125 * s.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * t.y }
  return { d: `M ${s.x} ${s.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${t.x} ${t.y}`, mid }
}

/**
 * Layered left-to-right layout that respects each node's real size (expanded nodes are taller and wider).
 * Connected modules go in columns by longest path from a source; unconnected ones fill a grid underneath.
 */
export function layoutNodes(ids: string[], edges: { from: string; to: string }[], sizeOf: (id: string) => { w: number; h: number }, opts: { gapX?: number; gapY?: number; pad?: number } = {}): Record<string, Pt> {
  const gapX = opts.gapX ?? 110
  const gapY = opts.gapY ?? 36
  const pad = opts.pad ?? 56
  const known = new Set(ids)
  const next = new Map<string, Set<string>>(ids.map((i) => [i, new Set<string>()]))
  const indeg = new Map<string, number>(ids.map((i) => [i, 0]))
  const connected = new Set<string>()
  for (const e of edges) {
    if (e.from === e.to || !known.has(e.from) || !known.has(e.to) || next.get(e.from)!.has(e.to)) continue
    next.get(e.from)!.add(e.to)
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1)
    connected.add(e.from)
    connected.add(e.to)
  }
  // Kahn's order; whatever is left sits in a cycle and is appended in input order
  const layer = new Map<string, number>()
  const deg = new Map(indeg)
  const queue = ids.filter((i) => connected.has(i) && !deg.get(i))
  const order: string[] = []
  while (queue.length) {
    const id = queue.shift()!
    order.push(id)
    for (const n of next.get(id)!) { deg.set(n, deg.get(n)! - 1); if (!deg.get(n)) queue.push(n) }
  }
  for (const i of ids) if (connected.has(i) && !order.includes(i)) order.push(i)
  for (const id of order) {
    const l = layer.get(id) ?? 0
    layer.set(id, l)
    for (const n of next.get(id)!) if (order.indexOf(n) > order.indexOf(id)) layer.set(n, Math.max(layer.get(n) ?? 0, l + 1))
  }
  const cols = new Map<number, string[]>()
  for (const id of order) cols.set(layer.get(id)!, [...(cols.get(layer.get(id)!) ?? []), id])
  const pos: Record<string, Pt> = {}
  let x = pad
  let bottom = pad
  for (const [, list] of [...cols.entries()].sort((a, b) => a[0] - b[0])) {
    let y = pad
    let w = 0
    for (const id of list) {
      const s = sizeOf(id)
      pos[id] = { x, y }
      y += s.h + gapY
      w = Math.max(w, s.w)
    }
    bottom = Math.max(bottom, y)
    x += w + gapX
  }
  const loose = ids.filter((i) => !connected.has(i))
  const perRow = Math.max(3, Math.min(5, Math.ceil(Math.sqrt(loose.length * 1.6))))
  let y = connected.size ? bottom + 24 : pad
  for (let r = 0; r * perRow < loose.length; r++) {
    const row = loose.slice(r * perRow, r * perRow + perRow)
    let cx = pad
    let h = 0
    for (const id of row) {
      const s = sizeOf(id)
      pos[id] = { x: cx, y }
      cx += s.w + gapX / 2
      h = Math.max(h, s.h)
    }
    y += h + gapY
  }
  return pos
}

/** Two rows of the same node: a small arc outside its right edge. */
export function sideArc(s: Pt, t: Pt, bulge = 36): { d: string; mid: Pt } {
  const x = Math.max(s.x, t.x) + bulge
  return { d: `M ${s.x} ${s.y} C ${x} ${s.y}, ${x} ${t.y}, ${t.x} ${t.y}`, mid: { x: x - bulge * 0.25, y: (s.y + t.y) / 2 } }
}
