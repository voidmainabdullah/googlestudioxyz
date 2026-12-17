import { createFileRoute } from '@tanstack/react-router'
import { WhatsAppInboxPage } from '#/pages/integrations/WhatsAppInboxPage'

export const Route = createFileRoute('/whatsapp')({
  head: () => ({ meta: [{ title: 'WhatsApp inbox · Zedue' }] }),
  component: WhatsAppInboxPage,
})
