import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Button } from '#/components/ui/Button'
import { Notice, Spinner } from '#/components/ui/misc'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { missingSupabaseVars, useAuthStore } from '#/genius/auth/authStore'
import { api, ApiFailure } from './api'

export interface ApiQuery<T> {
  data?: T
  error?: ApiFailure | Error
  loading: boolean
  reload: () => void
  setData: (updater: (prev: T | undefined) => T | undefined) => void
}

/** GET an authenticated JSON endpoint once the session is known. */
export function useApiData<T>(path: string): ApiQuery<T> {
  const status = useAuthStore((s) => s.status)
  const [data, setDataState] = useState<T>()
  const [error, setError] = useState<ApiFailure | Error>()
  const [loading, setLoading] = useState(true)
  const [nonce, setNonce] = useState(0)
  useEffect(() => {
    if (status !== 'signedIn') {
      setLoading(status === 'loading')
      return
    }
    let live = true
    setLoading(true)
    api<T>(path)
      .then((d) => { if (live) { setDataState(d); setError(undefined) } })
      .catch((e) => live && setError(e))
      .finally(() => live && setLoading(false))
    return () => { live = false }
  }, [path, status, nonce])
  const reload = useCallback(() => setNonce((n) => n + 1), [])
  const setData = useCallback((fn: (p: T | undefined) => T | undefined) => setDataState((p) => fn(p)), [])
  return { data, error, loading, reload, setData }
}

/** Renders the right neutral state for an account page: setup required, loading, error, or the content. */
export function Loadable<T>({ q, children, label }: { q: ApiQuery<T>; children: (data: T) => ReactNode; label?: string }) {
  const status = useAuthStore((s) => s.status)
  if (status === 'unconfigured') return <SetupRequired missing={missingSupabaseVars()}>{label ?? 'This page needs sign-in, which is not connected yet.'}</SetupRequired>
  if (q.data) return <>{children(q.data)}</>
  if (q.error) {
    if (q.error instanceof ApiFailure && q.error.setupRequired) return <SetupRequired missing={(q.error.data.missing as string[]) ?? []}>{q.error.message}</SetupRequired>
    if (q.error instanceof ApiFailure && q.error.code === 'forbidden') return <Notice tone="danger">You do not have access to this page.</Notice>
    return (
      <div role="alert" className="space-y-3">
        <Notice tone="danger">{q.error.message}</Notice>
        <Button size="sm" onClick={q.reload}>Try again</Button>
      </div>
    )
  }
  return <div className="flex items-center gap-2 py-6 text-[13px] text-muted" role="status"><Spinner size={14} />Loading…</div>
}
