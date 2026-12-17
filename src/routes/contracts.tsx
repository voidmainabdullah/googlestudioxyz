import { createFileRoute } from '@tanstack/react-router'
import { ContractsPage } from '#/crm/views/BillingPages'

export const Route = createFileRoute('/contracts')({
  head: () => ({ meta: [{ title: 'Contracts · Zedue' }] }),
  component: ContractsPage,
})
