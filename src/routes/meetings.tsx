import { createFileRoute } from '@tanstack/react-router'
import { MeetingsPage } from '#/pages/scheduling/MeetingsPage'

export const Route = createFileRoute('/meetings')({
  head: () => ({ meta: [{ title: 'Meetings · Zedue' }] }),
  component: MeetingsPage,
})
