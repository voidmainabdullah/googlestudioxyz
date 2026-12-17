import { Link } from '@tanstack/react-router'
import { buttonClass } from '#/components/ui/Button'

/** Shown when a page crashes: a clear message and a way out, never a blank screen. */
export function RouteError({ error, reset }: { error: unknown; reset: () => void }) {
  return (
    <div role="alert" className="mx-auto max-w-md px-4 py-20 text-center">
      <h1 className="text-lg font-semibold">Something went wrong on this page</h1>
      <p className="mt-1 text-[13px] text-muted">{error instanceof Error && error.message ? error.message.slice(0, 160) : 'An unexpected error occurred.'} Your data has not been changed.</p>
      <div className="mt-5 flex justify-center gap-2">
        <button type="button" onClick={reset} className={buttonClass('primary')}>Try again</button>
        <Link to="/genius" className="inline-flex h-9 items-center rounded-lg border border-line px-4 text-[13px] hover:bg-subtle">Back to Studio</Link>
      </div>
    </div>
  )
}
