import { useEffect } from 'react'
import { api } from '#/lib/api'
import { useAuthStore } from '#/genius/auth/authStore'

/**
 * Warms the server's AI working memory (facts, recent summaries) when a chat opens or the person starts typing, so the first
 * real prompt already has its context. Debounced, at most once per surface per 10 minutes in this browser session (the
 * server's working memory lives about that long), and silent on any failure.
 */
const WARM_FOR_MS = 10 * 60_000
const last = new Map<string, number>()

const stored = (surface: string): number => {
  try {
    return Number(sessionStorage.getItem(`ai-prefetch:${surface}`)) || 0
  } catch {
    return 0
  }
}

export function prefetchAi(surface: 'geni' | 'studio', workspace?: string): void {
  const now = Date.now()
  if (now - Math.max(last.get(surface) ?? 0, stored(surface)) < WARM_FOR_MS) return
  last.set(surface, now)
  try {
    sessionStorage.setItem(`ai-prefetch:${surface}`, String(now))
  } catch {
    /* private mode */
  }
  void api('/api/ai-prefetch', { body: { surface, ...(workspace ? { workspace: workspace.slice(0, 2000) } : {}) } }).catch(() => {})
}

/** Fire when `active` turns on, and again (debounced) when `typing` changes; both are no-ops while the warm window lasts. */
export function useAiPrefetch(surface: 'geni' | 'studio', active: boolean, typing = '', workspace?: () => string | undefined): void {
  const signedIn = useAuthStore((s) => s.status === 'signedIn')
  const started = typing.trim().length > 0
  useEffect(() => {
    if (!active || !signedIn) return
    const t = setTimeout(() => prefetchAi(surface, workspace?.()), started ? 400 : 150)
    return () => clearTimeout(t)
  }, [surface, active, signedIn, started])
}
