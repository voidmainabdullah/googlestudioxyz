import { createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PreviewWorld } from '#/genius/preview/world'
import { parseSelections, type GeniSelection } from '#/genius/selection'
import { loadWorld, guardStorage } from '#/components/preview/sandbox'
import { PreviewShell } from '#/components/preview/PreviewShell'
import { SelectLayer } from '#/components/preview/SelectLayer'
import { OVERVIEW_PAGE, isToFrame, type FromFrame } from '#/components/preview/protocol'

/**
 * The generated CRM, running on its own. It is meant to sit in an iframe inside Studio (and in the standalone /preview tab):
 * the parent sends the compiled design as a message, this page loads it into its OWN in-memory stores and renders the real app
 * components around it. It never signs in, never calls `initApp` and never writes the app's storage, so whatever is added, edited or
 * deleted here disappears with the frame and cannot reach the person's workspace.
 */
export const Route = createFileRoute('/preview-frame')({
  head: () => ({ meta: [{ title: 'Preview · Zedue' }, { name: 'robots', content: 'noindex' }] }),
  component: PreviewFrameRoute,
  errorComponent: FrameCrashed,
})

/** A crash while drawing the generated app: say so in the frame and tell Studio, which offers a retry. */
function FrameCrashed({ error }: { error: unknown }) {
  const message = (error instanceof Error ? error.message : 'The preview stopped working.').slice(0, 240)
  useEffect(() => {
    if (window.parent !== window) window.parent.postMessage({ t: 'geni:error', message } satisfies FromFrame, window.location.origin)
  }, [message])
  return <div role="alert" className="flex h-screen items-center justify-center bg-app px-6 text-center text-[13px] text-muted">The preview stopped working: {message}</div>
}

function PreviewFrameRoute() {
  const [world, setWorld] = useState<PreviewWorld | null>(null)
  const [version, setVersion] = useState(0)
  const [page, setPage] = useState(OVERVIEW_PAGE)
  const [selectOn, setSelectOn] = useState(false)
  const [held, setHeld] = useState<GeniSelection[]>([])
  const [clearTick, setClearTick] = useState(0)
  const [embedded, setEmbedded] = useState(true)
  const parentRef = useRef<Window | null>(null)

  const post = useCallback((m: FromFrame) => {
    const p = parentRef.current
    if (p && p !== window) p.postMessage(m, window.location.origin)
  }, [])

  useEffect(() => {
    guardStorage()
    parentRef.current = window.parent
    setEmbedded(window.parent !== window)
    const onMessage = (e: MessageEvent) => {
      // only the page that embeds this frame, from this origin
      if (e.origin !== window.location.origin || e.source !== window.parent || !isToFrame(e.data)) return
      const m = e.data
      switch (m.t) {
        case 'geni:world':
          try {
            loadWorld(m.world)
            setWorld(m.world)
            setVersion((v) => v + 1)
            if (m.page) setPage(m.page)
          } catch (err) {
            post({ t: 'geni:error', message: err instanceof Error ? err.message : 'The preview could not load' })
          }
          break
        case 'geni:page':
          setPage(m.page)
          break
        case 'geni:select-mode':
          setSelectOn(m.on)
          break
        case 'geni:selection':
          setHeld(parseSelections(m.selections))
          break
        case 'geni:clear':
          setClearTick((n) => n + 1)
          break
      }
    }
    window.addEventListener('message', onMessage)
    post({ t: 'geni:ready' })
    return () => window.removeEventListener('message', onMessage)
  }, [post])

  const onPage = useCallback(
    (id: string) => {
      setPage(id)
      post({ t: 'geni:page', page: id })
    },
    [post],
  )

  if (!embedded) return <div className="flex h-screen items-center justify-center bg-app px-6 text-center text-[13px] text-muted">This page shows the preview inside Genius Studio.</div>
  if (!world) return <div className="flex h-screen items-center justify-center bg-app text-[13px] text-muted">Loading preview…</div>
  return (
    <>
      <PreviewShell key={version} world={world} page={page} onPage={onPage} />
      {/* a clear from Studio (Esc there) remounts the layer, which drops its selection */}
      <SelectLayer key={clearTick} world={world} on={selectOn} held={held} post={post} />
    </>
  )
}
