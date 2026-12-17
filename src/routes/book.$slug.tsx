import { createFileRoute } from '@tanstack/react-router'
import { PublicBookingPage } from '#/pages/scheduling/PublicBookingPage'

export const Route = createFileRoute('/book/$slug')({
  head: () => ({ meta: [{ title: 'Book a time' }] }),
  component: PublicRoute,
})

function PublicRoute() {
  const { slug } = Route.useParams()
  return <PublicBookingPage slug={slug} />
}
