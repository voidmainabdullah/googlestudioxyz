import { createFileRoute } from '@tanstack/react-router'
import { AuthCallbackPage } from '#/pages/AuthCallbackPage'

export const Route = createFileRoute('/auth/callback')({
  head: () => ({ meta: [{ title: 'Signing in · Zedue' }] }),
  component: AuthCallbackPage,
})
