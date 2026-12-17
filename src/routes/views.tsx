import { createFileRoute, redirect } from '@tanstack/react-router'

// There is no view builder any more: people switch between the views a module already has. Old links go to the modules.
export const Route = createFileRoute('/views')({
  beforeLoad: () => {
    throw redirect({ to: '/modules', replace: true })
  },
})
