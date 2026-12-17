import { createFileRoute } from '@tanstack/react-router'
import { PaymentsPage } from '#/crm/views/BillingPages'

export const Route = createFileRoute('/payments')({
  head: () => ({ meta: [{ title: 'Payments · Zedue' }] }),
  component: PaymentsPage,
})
