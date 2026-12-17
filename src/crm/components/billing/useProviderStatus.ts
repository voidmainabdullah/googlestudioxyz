import { useCallback, useEffect, useState } from 'react'
import { ApiFailure } from '#/lib/api'
import { missingSupabaseVars, useAuthStore } from '#/genius/auth/authStore'
import { fetchProviderStatus, type ProviderStatus } from '../../billing/sync'

export type ProviderState =
  | { state: 'loading' }
  | { state: 'ready'; status: ProviderStatus }
  | { state: 'setup'; missing: string[]; message?: string }
  | { state: 'signedOut' }
  | { state: 'error'; message: string }

/** Whether the server can create provider payment links / receive webhooks, and the verified events so far. */
export function useProviderStatus(): ProviderState & { reload: () => void } {
  const auth = useAuthStore((s) => s.status)
  const [st, setSt] = useState<ProviderState>({ state: 'loading' })
  const [n, setN] = useState(0)
  useEffect(() => {
    if (auth === 'unconfigured') return setSt({ state: 'setup', missing: missingSupabaseVars(), message: 'Provider payments need sign-in, which is not connected yet.' })
    if (auth === 'loading') return setSt({ state: 'loading' })
    if (auth !== 'signedIn') return setSt({ state: 'signedOut' })
    let live = true
    fetchProviderStatus()
      .then((status) => live && setSt({ state: 'ready', status }))
      .catch((e) => {
        if (!live) return
        if (e instanceof ApiFailure && e.setupRequired) setSt({ state: 'setup', missing: (e.data.missing as string[]) ?? [], message: e.message })
        else setSt({ state: 'error', message: e instanceof Error ? e.message : 'Could not reach the server.' })
      })
    return () => { live = false }
  }, [auth, n])
  const reload = useCallback(() => setN((x) => x + 1), [])
  return { ...st, reload }
}
