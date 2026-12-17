/**
 * Fire-and-forget work that must never block or fail a reply (indexing, cache writes, audit rows). On Cloudflare Workers the
 * promise is handed to `waitUntil` from `cloudflare:workers`, so the isolate keeps it alive after the response; elsewhere
 * (unit tests, Node) it simply runs detached. Errors are swallowed and logged.
 */
type WaitUntil = (p: Promise<unknown>) => void

let resolved: Promise<WaitUntil | null> | undefined
const pending = new Set<Promise<unknown>>()

function workerWaitUntil(): Promise<WaitUntil | null> {
  if (!resolved) {
    const spec = 'cloudflare:workers'
    resolved = import(/* @vite-ignore */ spec)
      .then((m: { waitUntil?: WaitUntil }) => (typeof m.waitUntil === 'function' ? m.waitUntil : null))
      .catch(() => null)
  }
  return resolved
}

let override: WaitUntil | null | undefined
/** tests: route background work somewhere observable (null = plain detached promises) */
export const setWaitUntil = (fn: WaitUntil | null | undefined) => {
  override = fn
}

export function runInBackground(label: string, task: () => Promise<unknown>): void {
  const p = Promise.resolve()
    .then(task)
    .catch((e) => console.warn(`[ai-bg] ${label} failed:`, e instanceof Error ? e.message : e))
    .finally(() => pending.delete(p))
  pending.add(p)
  if (override !== undefined) {
    override?.(p)
    return
  }
  void workerWaitUntil().then((wu) => {
    try {
      wu?.(p)
    } catch {
      /* outside a request context */
    }
  })
}

/** tests: wait for every background task started so far */
export async function flushBackground(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending])
}
