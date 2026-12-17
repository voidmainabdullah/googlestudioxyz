import { createFileRoute } from '@tanstack/react-router'
import { OwnerPage } from '#/pages/OwnerPage'

export const Route = createFileRoute('/owner')({
  head: () => ({ meta: [{ title: 'Owner · Zedue' }] }),
  component: OwnerPage,
})
