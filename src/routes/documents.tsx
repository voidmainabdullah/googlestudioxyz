import { createFileRoute } from '@tanstack/react-router'
import { DocumentsPage } from '#/crm/views/DocumentsPage'

export const Route = createFileRoute('/documents')({
  head: () => ({ meta: [{ title: 'Documents · Zedue' }] }),
  component: DocumentsPage,
})
