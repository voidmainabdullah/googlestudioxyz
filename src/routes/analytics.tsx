import { createFileRoute, redirect } from '@tanstack/react-router'

// Analytics lives in Account settings now.
export const Route = createFileRoute('/analytics')({
  beforeLoad: () => {
    throw redirect({ to: '/settings', search: { section: 'analytics' }, replace: true })
  },
})
