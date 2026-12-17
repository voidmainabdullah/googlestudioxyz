import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { PreviewFrame } from '#/components/preview/PreviewFrame'
import { OVERVIEW_PAGE } from '#/components/preview/protocol'
import { readStashedPreview, type PApp } from '#/components/studio/previewModel'

export const Route = createFileRoute('/preview')({
  head: () => ({ meta: [{ title: 'Preview · Zedue' }] }),
  component: StandalonePreview,
})

/** The latest Studio preview in its own tab. No sign-in and no workspace: it only reads what Studio stashed in this browser. */
function StandalonePreview() {
  // undefined: still reading; null: stored but unreadable; false: nothing was stored
  const [app, setApp] = useState<PApp | null | false | undefined>(undefined)
  const [page, setPage] = useState(OVERVIEW_PAGE)
  const [w, setW] = useState(1200)
  useEffect(() => {
    try {
      // an older preview (before the real-modules preview) has no world and no reason: it is unreadable, not "empty"
      setApp(readStashedPreview() ?? false)
    } catch {
      setApp(null)
    }
    const on = () => setW(window.innerWidth)
    on()
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  if (app === undefined) return <div className="h-screen bg-app" />
  if (app === false) return <div data-testid="preview-empty" className="flex h-screen items-center justify-center bg-app px-6 text-center text-[13px] text-muted">Nothing to preview yet. Build a CRM in Genius Studio first, then open the preview from there.</div>
  if (!app) return <div role="alert" data-testid="preview-unreadable" className="flex h-screen items-center justify-center bg-app px-6 text-center text-[13px] text-muted">This preview could not be read. Open it again from Genius Studio.</div>
  return (
    <div className="h-screen bg-app">
      <PreviewFrame world={app.world} error={app.error} page={page} onPage={setPage} device={w < 560 ? 'mobile' : w < 820 ? 'tablet' : 'desktop'} selectMode={false} held={[]} onAsk={() => {}} />
    </div>
  )
}
