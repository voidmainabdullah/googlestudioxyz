import { useCallback, useEffect, useRef, useState } from 'react'
import { parseSelections, type GeniSelection } from '#/genius/selection'
import { cn } from '#/utils/id'
import { isFromFrame, type ToFrame } from '#/components/preview/protocol'
import { EMBED_NAME, EMBED_START, embedPathOk } from './embed'

export interface WorkspaceFrameProps {
  /** the page to show; changing it navigates inside the frame without reloading it */
  path?: string
  /** the frame shows another page (the person clicked a link inside it) */
  onLocation?: (path: string) => void
  selectMode: boolean
  held: GeniSelection[]
  /** "Ask Geni about this" was pressed inside the frame */
  onAsk: (s: GeniSelection) => void
  className?: string
  startTimeoutMs?: number
}

const START_TIMEOUT_MS = 25_000

/**
 * The live workspace beside the chat: the real app in a same-origin iframe, so every space, module and page can be opened and used
 * here, and edited in place, while Genius stays visible. It is the same session and the same data as the rest of the app. Studio
 * only sends it navigation and Select mode, and receives where it is and what was selected (validated like the generated preview).
 */
export function WorkspaceFrame({ path = EMBED_START, onLocation, selectMode, held, onAsk, className, startTimeoutMs = START_TIMEOUT_MS }: WorkspaceFrameProps) {
  const frame = useRef<HTMLIFrameElement | null>(null)
  const ready = useRef(false)
  const [loaded, setLoaded] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [failure, setFailure] = useState<string | null>(null)
  // the first page is the iframe's address; later changes are messages, so the frame is never reloaded by a re-render
  const [initial] = useState(() => (embedPathOk(path) ? path : EMBED_START))
  const latest = useRef({ path, selectMode, held })
  latest.current = { path, selectMode, held }
  const here = useRef(initial)

  const send = useCallback((m: ToFrame) => {
    const win = frame.current?.contentWindow
    if (win && ready.current) win.postMessage(m, window.location.origin)
  }, [])

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || e.source !== frame.current?.contentWindow || !isFromFrame(e.data)) return
      const m = e.data
      if (m.t === 'geni:ready') {
        ready.current = true
        setLoaded(true)
        setFailure(null)
        const l = latest.current
        send({ t: 'geni:select-mode', on: l.selectMode })
        send({ t: 'geni:selection', selections: l.held })
      } else if (m.t === 'geni:location') {
        here.current = m.path
        onLocation?.(m.path)
      } else if (m.t === 'geni:error') setFailure(m.message.slice(0, 240) || 'The workspace stopped working.')
      else if (m.t === 'geni:ask') {
        const [sel] = parseSelections([m.selection])
        if (sel) onAsk(sel)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [send, onAsk, onLocation])

  useEffect(() => {
    ready.current = false
    setLoaded(false)
    setFailure(null)
    const t = setTimeout(() => { if (!ready.current) setFailure('The workspace did not start. Check your connection and try again.') }, startTimeoutMs)
    return () => clearTimeout(t)
  }, [attempt, startTimeoutMs])

  useEffect(() => { if (embedPathOk(path) && path !== here.current) send({ t: 'geni:navigate', to: path }) }, [path, send])
  useEffect(() => { send({ t: 'geni:select-mode', on: selectMode }) }, [selectMode, send])
  useEffect(() => { send({ t: 'geni:selection', selections: held }) }, [held, send])
  useEffect(() => {
    if (!selectMode) return
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') send({ t: 'geni:clear' }) }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [selectMode, send])

  return (
    <div className={cn('relative h-full w-full min-w-0 bg-app', className)} role="region" aria-label="Workspace" data-testid="workspace-frame">
      {failure ? (
        <div role="alert" data-testid="workspace-failed" className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-[13px] text-muted">
          <span>{failure}</span>
          <button type="button" onClick={() => setAttempt((n) => n + 1)} className="h-8 rounded-lg bg-subtle px-3 text-fg transition hover:bg-line">Try again</button>
        </div>
      ) : (
        <iframe key={attempt} ref={frame} name={EMBED_NAME} src={initial} title="Your workspace" className="block h-full w-full border-0" />
      )}
      {!loaded && !failure && <div data-testid="workspace-loading" className="pointer-events-none absolute inset-0 flex items-center justify-center bg-app text-[13px] text-muted">Opening your workspace…</div>}
    </div>
  )
}
