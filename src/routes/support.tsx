import { createFileRoute } from '@tanstack/react-router'
import { SupportPage } from '#/pages/integrations/SupportPage'

export const Route = createFileRoute('/support')({
  head: () => ({ meta: [{ title: 'Support tickets · Zedue' }] }),
  component: SupportPage,
})
