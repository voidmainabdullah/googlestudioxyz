import { createFileRoute, redirect } from '@tanstack/react-router'

// The dashboard builder lives in Account settings now; old links and saved sidebars still land there.
export const Route = createFileRoute('/dashboards')({
  beforeLoad: () => {
    throw redirect({ to: '/settings', search: { section: 'dashboard' }, replace: true })
  },
})
