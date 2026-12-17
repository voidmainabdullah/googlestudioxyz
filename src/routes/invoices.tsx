import { createFileRoute } from '@tanstack/react-router'
import { InvoicesPage } from '#/crm/views/BillingPages'

export const Route = createFileRoute('/invoices')({
  head: () => ({ meta: [{ title: 'Invoices · Zedue' }] }),
  component: InvoicesPage,
})
