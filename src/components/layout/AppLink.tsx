import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import type { ReactNode } from 'react'

/** "/path?a=1&b=2" -> the path and a search object, so links can carry a query string (`/workspace-settings?section=billing`). */
function target(to: string): { to: never; search?: never } {
  const at = to.indexOf('?')
  if (at < 0) return { to: to as never }
  return { to: to.slice(0, at) as never, search: Object.fromEntries(new URLSearchParams(to.slice(at + 1))) as never }
}

export function AppLink({ to, className, children, onClick, title }: { to: string; className?: string; children: ReactNode; onClick?: () => void; title?: string }) {
  return (
    <Link {...target(to)} className={className} onClick={onClick} title={title}>
      {children}
    </Link>
  )
}

export function useGo() {
  const navigate = useNavigate()
  return (to: string) => void navigate(target(to))
}

export function usePathname(): string {
  return useRouterState({ select: (s) => s.location.pathname })
}
