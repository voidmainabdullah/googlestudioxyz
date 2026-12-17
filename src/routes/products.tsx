import { createFileRoute } from '@tanstack/react-router'
import { ProductsPage } from '#/crm/views/BillingPages'

export const Route = createFileRoute('/products')({
  head: () => ({ meta: [{ title: 'Products · Zedue' }] }),
  component: ProductsPage,
})
