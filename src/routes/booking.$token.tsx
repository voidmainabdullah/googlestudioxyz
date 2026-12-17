import { createFileRoute } from '@tanstack/react-router'
import { ManageBookingPage } from '#/pages/scheduling/PublicBookingPage'

export const Route = createFileRoute('/booking/$token')({
  head: () => ({ meta: [{ title: 'Your booking' }, { name: 'robots', content: 'noindex' }] }),
  component: PublicRoute,
})

function PublicRoute() {
  const { token } = Route.useParams()
  return <ManageBookingPage token={token} />
}
