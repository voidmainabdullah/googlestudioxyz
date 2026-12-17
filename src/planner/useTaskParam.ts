import { useEffect } from 'react'
import { useRouterState } from '@tanstack/react-router'

/** Calls `open(id)` whenever the URL's `?task=<id>` changes (deep links from the share button, booking history, meetings). */
export function useTaskParam(open: (id: string) => void) {
  const task = useRouterState({ select: (s) => (s.location.search as Record<string, unknown>).task })
  useEffect(() => {
    if (typeof task === 'string' && task) open(task)
  }, [task])
}
