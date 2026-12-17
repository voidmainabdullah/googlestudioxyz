import { createFileRoute, redirect } from '@tanstack/react-router'

// Reports live in Account settings now.
export const Route = createFileRoute('/reports')({
  beforeLoad: () => {
    throw redirect({ to: '/settings', search: { section: 'reports' }, replace: true })
  },
})
