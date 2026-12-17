import { createFileRoute, redirect } from '@tanstack/react-router'

// Roles are added under People in Workspace settings.
export const Route = createFileRoute('/roles')({
  beforeLoad: () => {
    throw redirect({ to: '/workspace-settings', search: { section: 'roles' }, replace: true })
  },
})
