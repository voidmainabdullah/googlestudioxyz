import { createFileRoute, redirect } from '@tanstack/react-router'

// Members are listed under People in Workspace settings.
export const Route = createFileRoute('/team')({
  beforeLoad: () => {
    throw redirect({ to: '/workspace-settings', search: { section: 'people' }, replace: true })
  },
})
