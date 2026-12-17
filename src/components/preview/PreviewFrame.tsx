import { useCallback, useEffect, useRef, useState } from 'react'
import type { PreviewWorld } from '#/genius/preview/world'
import { parseSelections, type GeniSelection } from '#/genius/selection'
import { cn } from '#/utils/id'
import { FRAME_PATH, OVERVIEW_PAGE, isFromFrame, type ToFrame } from './protocol'

export type Device = 'desktop' | 'tablet' | 'mobile'

export interface PreviewFrameProps {
  /** the generated CRM; null when the design could not be compiled */
  world: PreviewWorld | null
  /** the problem to show instead when `world` is null */
  error?: string
  /** the page shown: OVERVIEW_PAGE or a module id (the id the AI knows) */
  page: string
  onPage: (page: string) => void
  device: Device
  selectMode: boolean
  /** the targets already held as chips (outlined softly in the preview) */
  held: GeniSelection[]
  /** "Ask Geni about this" was pressed in the preview */
  onAsk: (s: GeniSelection) => void
  className?: string
  /** how long the frame may take to start before the person is told and offered a retry (tests shorten it) */
  startTimeoutMs?: number
}

/** a cold start of the app's bundle in the frame can be slow on a poor connection; past this it is treated as failed */
export const FRAME_START_TIMEOUT_MS = 20_000

/**
 * The generated CRM in an iframe (see routes/preview-frame.tsx): a separate document with its own in-memory copy of the app, so the
 * real forms, tables and views run with working add / edit / delete and validation while nothing reaches the person's workspace.
 * The iframe's own width is the device width, so the app's responsive layouts are the real ones.
 */
export function PreviewFrame({ world, error, page, onPage, device, selectMode, held, onAsk, className, startTimeoutMs = FRAME_START_TIMEOUT_MS }: PreviewFrameProps) {
  const frame = useRef<HTMLIFrameElement | null>(null)
  const ready = useRef(false)
  const [loaded, setLoaded] = useState(false)
  // a frame that never starts (blocked, offline, a crash while loading) or that reports an error is shown as such, with a retry
  const [attempt, setAttempt] = useState(0)
  const [failure, setFailure] = useState<string | null>(null)
  const latest = useRef({ world, page, selectMode, held })
  latest.current = { world, page, selectMode, held }

  const send = useCallback((m: ToFrame) => {
    const win = frame.current?.contentWindow
    if (win && ready.current) win.postMessage(m, window.location.origin)
  }, [])

  // the frame announces itself when its page has started; everything it needs is sent then, and again whenever it changes
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.source !== frame.current?.contentWindow || !isFromFrame(e.data)) return
      const m = e.data
      if (m.t === 'geni:ready') {
        ready.current = true
        setLoaded(true)
        setFailure(null)
        const l = latest.current
        if (l.world) send({ t: 'geni:world', world: l.world, page: l.page })
        send({ t: 'geni:select-mode', on: l.selectMode })
        send({ t: 'geni:selection', selections: l.held })
      } else if (m.t === 'geni:error') setFailure(m.message.slice(0, 240) || 'The preview stopped working.')
      else if (m.t === 'geni:page') onPage(m.page)
      else if (m.t === 'geni:ask') {
        const [sel] = parseSelections([m.selection])
        if (sel) onAsk(sel)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [send, onPage, onAsk])

  const blocked = !!error && !world
  // (re)starting the frame: a fresh document must announce itself within the time allowed
  useEffect(() => {
    ready.current = false
    setLoaded(false)
    setFailure(null)
    if (blocked) return
    const t = setTimeout(() => {
      if (!ready.current) setFailure('The preview did not start. Check your connection and try again.')
    }, startTimeoutMs)
    return () => clearTimeout(t)
  }, [attempt, startTimeoutMs, blocked])

  useEffect(() => { if (world) send({ t: 'geni:world', world, page: latest.current.page }) }, [world, send])
  useEffect(() => { send({ t: 'geni:page', page }) }, [page, send])
  useEffect(() => { send({ t: 'geni:select-mode', on: selectMode }) }, [selectMode, send])
  useEffect(() => { send({ t: 'geni:selection', selections: held }) }, [held, send])

  // Esc here (focus outside the frame) clears the selection inside it
  useEffect(() => {
    if (!selectMode) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') send({ t: 'geni:clear' })
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [selectMode, send])

  return (
    <div className={cn('flex h-full justify-center bg-surface', className)} role="region" aria-label="Preview navigation and content" data-testid="preview-frame" data-device={device}>
      <div className={cn('relative h-full w-full min-w-0 bg-app', device === 'tablet' && 'max-w-[768px] border-x border-line', device === 'mobile' && 'max-w-[390px] border-x border-line')}>
        {blocked ? (
          <div role="alert" data-testid="preview-error" className="flex h-full items-center justify-center px-6 text-center text-[13px] text-muted">This design could not be drawn yet: {error}</div>
        ) : failure ? (
          <div role="alert" data-testid="preview-failed" className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-[13px] text-muted">
            <span>{failure}</span>
            <button type="button" onClick={() => setAttempt((n) => n + 1)} className="h-8 rounded-lg bg-subtle px-3 text-fg transition hover:bg-line">Try again</button>
          </div>
        ) : (
          <iframe key={attempt} ref={frame} src={FRAME_PATH} title="Generated CRM preview" className="block h-full w-full border-0" onLoad={() => { /* the frame's own ready message does the handshake */ }} />
        )}
        {!loaded && !error && !failure && <div data-testid="preview-loading" className="pointer-events-none absolute inset-0 flex items-center justify-center bg-app text-[13px] text-muted">Loading preview…</div>}
      </div>
    </div>
  )
}

export { OVERVIEW_PAGE }
