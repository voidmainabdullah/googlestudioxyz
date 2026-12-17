import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronUp, Sparkles, X } from 'lucide-react'
import { GeniSelection } from '#/genius/selection'
import { selectionExists, selectionFromTarget, targetFromSelection, type PreviewTarget, type PreviewWorld } from '#/genius/preview/world'
import { chainAt, displayOf, locateTarget, targetKey } from './domTargets'
import type { FromFrame } from './protocol'

/**
 * Select mode, drawn inside the preview frame.
 *
 *  - hover: a thin blue outline and a small tag ("Module: Tenants", "Field: Email", "Form: New tenant", "Text: Heading")
 *  - click: a solid 2px blue outline with rounded corners and a floating bar: "Ask Geni about this", a step outwards to the
 *    enclosing target, and a close button. Every form also shows a small "Form" handle so a whole form is easy to pick.
 *  - Esc clears. Nothing underneath reacts while the mode is on (clicks are taken in the capture phase).
 *  - the selection is kept as data (store ids), not as an element, so it is found again after the preview refreshes; it is dropped
 *    when its target no longer exists.
 */
const BLUE = '#3b82f6'

interface Box { x: number; y: number; w: number; h: number }
interface Current { chain: PreviewTarget[]; i: number; asked: boolean }
interface Snap { hover: (Box & { text: string }) | null; cur: (Box & { text: string; parent?: string }) | null; handles: { x: number; y: number; key: string }[]; soft: Box[] }

const same = (a: Snap, b: Snap) => JSON.stringify(a) === JSON.stringify(b)
const boxOf = (el: Element): Box => {
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
}
const toSelection = (world: PreviewWorld, t: PreviewTarget): GeniSelection | null => {
  const r = GeniSelection.safeParse(selectionFromTarget(world, t))
  return r.success ? r.data : null
}

export function SelectLayer({ world, on, held, post }: { world: PreviewWorld | null; on: boolean; held: GeniSelection[]; post: (m: FromFrame) => void }) {
  const [snap, setSnap] = useState<Snap>({ hover: null, cur: null, handles: [], soft: [] })
  const hoverRef = useRef<PreviewTarget | null>(null)
  const curRef = useRef<Current | null>(null)
  const worldRef = useRef(world)
  const heldRef = useRef(held)
  worldRef.current = world
  heldRef.current = held
  const [, force] = useState(0)

  const report = useCallback(
    (c: Current | null) => {
      curRef.current = c
      const w = worldRef.current
      post({ t: 'geni:select', selection: c && w ? toSelection(w, c.chain[c.i]) : null })
      force((n) => n + 1)
    },
    [post],
  )

  const clear = useCallback(() => {
    hoverRef.current = null
    if (curRef.current) report(null)
  }, [report])

  // selecting: the chain comes from what was clicked; the first item is the innermost target
  const choose = useCallback(
    (items: { target: PreviewTarget }[], i = 0) => {
      if (!items.length) return
      report({ chain: items.map((x) => x.target), i, asked: false })
    },
    [report],
  )

  // leaving select mode drops the selection (the chips in the composer stay)
  useEffect(() => {
    if (!on) {
      hoverRef.current = null
      if (curRef.current) report(null)
    }
  }, [on, report])

  // the pointer: hover tags, clicks and keys while the mode is on
  useEffect(() => {
    if (!on) return
    const inUi = (e: Event) => (e.target instanceof Element ? !!e.target.closest('[data-geni-ui]') : false)
    const move = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || inUi(e)) return
      const chain = chainAt(e.target instanceof Element ? e.target : null)
      hoverRef.current = chain[0]?.target ?? null
    }
    const leave = () => {
      hoverRef.current = null
    }
    const stop = (e: Event) => {
      if (inUi(e)) return
      e.preventDefault()
      e.stopPropagation()
    }
    const click = (e: MouseEvent) => {
      if (inUi(e)) return
      e.preventDefault()
      e.stopPropagation()
      const chain = chainAt(e.target instanceof Element ? e.target : null)
      if (!chain.length) {
        if (curRef.current) report(null)
        return
      }
      // clicking inside what is already selected, with Alt held, steps outwards
      const cur = curRef.current
      if (cur && e.altKey && cur.i + 1 < cur.chain.length && chain.some((c) => targetKey(c.target) === targetKey(cur.chain[cur.i]))) {
        report({ ...cur, i: cur.i + 1, asked: false })
        return
      }
      choose(chain, 0)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (curRef.current || hoverRef.current) {
        e.preventDefault()
        e.stopPropagation()
        clear()
      }
    }
    const blocked = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'contextmenu', 'auxclick', 'submit'] as const
    document.addEventListener('pointermove', move, true)
    document.documentElement.addEventListener('pointerleave', leave)
    document.addEventListener('click', click, true)
    document.addEventListener('keydown', key, true)
    blocked.forEach((n) => document.addEventListener(n, stop, true))
    document.documentElement.style.cursor = 'crosshair'
    return () => {
      document.removeEventListener('pointermove', move, true)
      document.documentElement.removeEventListener('pointerleave', leave)
      document.removeEventListener('click', click, true)
      document.removeEventListener('keydown', key, true)
      blocked.forEach((n) => document.removeEventListener(n, stop, true))
      document.documentElement.style.cursor = ''
    }
  }, [on, report, choose, clear])

  // keep the selection across a refresh (the preview is rebuilt after Geni applies a change, and sending the message empties the
  // composer chips) when its target is still there; drop it when the target is gone
  useEffect(() => {
    const cur = curRef.current
    if (!cur || !world) return
    const sel = toSelection(world, cur.chain[cur.i])
    if (!sel || !selectionExists(world, sel)) report(null)
  }, [world, report])

  // measure every frame while something is drawn: the page scrolls, the layout moves, a modal opens
  useEffect(() => {
    if (!on) {
      setSnap((s) => (s.hover || s.cur || s.handles.length || s.soft.length ? { hover: null, cur: null, handles: [], soft: [] } : s))
      return
    }
    let raf = 0
    const tick = () => {
      const w = worldRef.current
      const next: Snap = { hover: null, cur: null, handles: [], soft: [] }
      const cur = curRef.current
      const curKey = cur ? targetKey(cur.chain[cur.i]) : ''
      const h = hoverRef.current
      if (h && targetKey(h) !== curKey) {
        const el = locateTarget(h)
        if (el) next.hover = { ...boxOf(el), text: displayOf(h) }
      }
      if (cur) {
        const el = locateTarget(cur.chain[cur.i])
        if (el) next.cur = { ...boxOf(el), text: displayOf(cur.chain[cur.i]), parent: cur.i + 1 < cur.chain.length ? displayOf(cur.chain[cur.i + 1]) : undefined }
      }
      document.querySelectorAll('[data-geni-kind="form"]').forEach((f, n) => {
        const b = f.getBoundingClientRect()
        if (b.width > 0 && b.height > 0) next.handles.push({ x: Math.max(4, Math.round(b.left)), y: Math.max(4, Math.round(b.top) - 24), key: String(n) })
      })
      if (w) {
        for (const s of heldRef.current) {
          const t = targetFromSelection(w, s)
          if (cur && targetKey(t) === curKey) continue
          const el = locateTarget(t)
          if (el) next.soft.push(boxOf(el))
        }
      }
      setSnap((prev) => (same(prev, next) ? prev : next))
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [on])

  if (!on) return null
  const cur = curRef.current

  const ask = () => {
    const c = curRef.current
    const w = worldRef.current
    if (!c || !w) return
    const sel = toSelection(w, c.chain[c.i])
    if (!sel) return
    curRef.current = { ...c, asked: true }
    post({ t: 'geni:ask', selection: sel })
  }
  const parent = () => {
    const c = curRef.current
    if (c && c.i + 1 < c.chain.length) report({ ...c, i: c.i + 1, asked: false })
  }
  const pickHandle = (n: number) => {
    const el = document.querySelectorAll('[data-geni-kind="form"]')[n]
    if (!el) return
    const chain = chainAt(el)
    choose(chain.length ? chain : [], 0)
  }

  const vw = typeof window === 'undefined' ? 1000 : window.innerWidth
  const vh = typeof window === 'undefined' ? 800 : window.innerHeight
  const BAR_W = Math.min(vw - 16, 330)
  const bar = (() => {
    if (!snap.cur) return null
    const below = snap.cur.y + snap.cur.h + 8 + 40 < vh
    const y = below ? snap.cur.y + snap.cur.h + 8 : Math.max(8, snap.cur.y - 48)
    const x = Math.min(Math.max(8, snap.cur.x), Math.max(8, vw - BAR_W - 8))
    return { x, y: Math.min(Math.max(8, y), vh - 48) }
  })()

  return (
    <div data-geni-ui="" aria-live="polite" style={{ position: 'fixed', inset: 0, zIndex: 2147483000, pointerEvents: 'none', fontFamily: 'inherit' }}>
      {snap.soft.map((b, i) => (
        <div key={i} style={{ position: 'absolute', left: b.x - 2, top: b.y - 2, width: b.w + 4, height: b.h + 4, border: `1.5px dashed ${BLUE}`, borderRadius: 7, opacity: 0.55 }} />
      ))}
      {snap.hover && (
        <>
          <div data-testid="geni-hover" style={{ position: 'absolute', left: snap.hover.x, top: snap.hover.y, width: snap.hover.w, height: snap.hover.h, border: `1px solid ${BLUE}`, borderRadius: 4, background: 'rgba(59,130,246,0.06)' }} />
          <Tag x={snap.hover.x} y={Math.max(2, snap.hover.y - 20)} text={snap.hover.text} maxX={vw} />
        </>
      )}
      {snap.handles.map((h, n) => (
        <button
          key={h.key}
          type="button"
          data-geni-ui=""
          onClick={() => pickHandle(n)}
          style={{ position: 'absolute', left: h.x, top: h.y, pointerEvents: 'auto', height: 20, padding: '0 8px', borderRadius: 6, background: BLUE, color: '#fff', fontSize: 11, fontWeight: 600, border: 'none', cursor: 'pointer', boxShadow: '0 1px 4px rgba(0,0,0,.25)' }}
        >
          Form
        </button>
      ))}
      {snap.cur && cur && (
        <>
          <div data-testid="geni-selected" style={{ position: 'absolute', left: snap.cur.x - 2, top: snap.cur.y - 2, width: snap.cur.w + 4, height: snap.cur.h + 4, border: `2px solid ${BLUE}`, borderRadius: 6, boxShadow: '0 0 0 3px rgba(59,130,246,0.18)' }} />
          {bar && (
            <div
              data-geni-ui=""
              role="toolbar"
              aria-label="Selected element"
              style={{ position: 'absolute', left: bar.x, top: bar.y, width: BAR_W, pointerEvents: 'auto', display: 'flex', alignItems: 'center', gap: 6, padding: 5, borderRadius: 10, background: '#0f172a', color: '#fff', fontSize: 12, boxShadow: '0 6px 24px rgba(0,0,0,.35)' }}
            >
              <span title={snap.cur.text} style={{ minWidth: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', padding: '0 4px', color: '#cbd5e1' }}>{snap.cur.text}</span>
              {snap.cur.parent && (
                <button type="button" data-geni-ui="" onClick={parent} title={`Select the enclosing ${snap.cur.parent}`} aria-label="Select the enclosing element" style={{ display: 'flex', alignItems: 'center', gap: 2, height: 28, padding: '0 6px', borderRadius: 7, background: 'rgba(255,255,255,.1)', color: '#fff', border: 'none', cursor: 'pointer' }}>
                  <ChevronUp size={14} />
                </button>
              )}
              <button type="button" data-geni-ui="" onClick={ask} style={{ display: 'flex', alignItems: 'center', gap: 5, height: 28, padding: '0 10px', borderRadius: 7, background: BLUE, color: '#fff', fontWeight: 600, border: 'none', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                <Sparkles size={13} /> Ask Genius about this
              </button>
              <button type="button" data-geni-ui="" onClick={clear} aria-label="Clear selection" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 28, height: 28, borderRadius: 7, background: 'transparent', color: '#94a3b8', border: 'none', cursor: 'pointer' }}>
                <X size={14} />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function Tag({ x, y, text, maxX }: { x: number; y: number; text: string; maxX: number }) {
  return (
    <div style={{ position: 'absolute', left: Math.min(x, Math.max(4, maxX - 190)), top: y, maxWidth: 186, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', height: 18, lineHeight: '18px', padding: '0 6px', borderRadius: 4, background: BLUE, color: '#fff', fontSize: 11, fontWeight: 600 }}>{text}</div>
  )
}
