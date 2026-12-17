import { createFileRoute } from '@tanstack/react-router'
import { FormsPage } from '#/pages/FormsPage'

export const Route = createFileRoute('/forms')({
  head: () => ({ meta: [{ title: 'Create forms · Zedue' }] }),
  component: FormsPage,
})
