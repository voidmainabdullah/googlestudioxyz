import { createFileRoute, redirect } from '@tanstack/react-router'

// The old "My Workspace" tools page is gone; its details are on the Dashboard and in Workspace settings.
export const Route = createFileRoute('/my-workspace')({
  beforeLoad: () => {
    throw redirect({ to: '/overview', replace: true })
  },
})
