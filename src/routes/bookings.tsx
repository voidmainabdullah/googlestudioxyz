import { createFileRoute } from '@tanstack/react-router'
import { BookingsPage } from '#/pages/scheduling/BookingsPage'

export const Route = createFileRoute('/bookings')({
  head: () => ({ meta: [{ title: 'Bookings · Zedue' }] }),
  component: BookingsPage,
})
