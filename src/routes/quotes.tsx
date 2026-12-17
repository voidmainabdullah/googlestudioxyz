import { createFileRoute } from '@tanstack/react-router'
import { QuotesPage } from '#/crm/views/BillingPages'

export const Route = createFileRoute('/quotes')({
  head: () => ({ meta: [{ title: 'Quotes · Zedue' }] }),
  component: QuotesPage,
})
