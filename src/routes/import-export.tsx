import { createFileRoute, redirect } from '@tanstack/react-router'

// Import / Export lives in Account settings now.
export const Route = createFileRoute('/import-export')({
  beforeLoad: () => {
    throw redirect({ to: '/settings', search: { section: 'import-export' }, replace: true })
  },
})
