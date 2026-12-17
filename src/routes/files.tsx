import { createFileRoute, redirect } from '@tanstack/react-router'

// Cloud files live in Workspace settings now.
export const Route = createFileRoute('/files')({
  beforeLoad: () => {
    throw redirect({ to: '/workspace-settings', search: { section: 'files' }, replace: true })
  },
})
