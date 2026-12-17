import { createFileRoute, redirect } from '@tanstack/react-router'

// Usage & Credits lives in Workspace settings now.
export const Route = createFileRoute('/usage')({
  beforeLoad: () => {
    throw redirect({ to: '/workspace-settings', search: { section: 'usage' }, replace: true })
  },
})
