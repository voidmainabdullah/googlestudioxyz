import { createFileRoute, redirect } from '@tanstack/react-router'

// Customization lives in Workspace settings now.
export const Route = createFileRoute('/customisation')({
  beforeLoad: () => {
    throw redirect({ to: '/workspace-settings', search: { section: 'customization' }, replace: true })
  },
})
