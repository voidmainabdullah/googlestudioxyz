import { createFileRoute } from '@tanstack/react-router'
import { RecordPage } from '#/crm/record/RecordPage'

export const Route = createFileRoute('/r/$moduleId/$recordId')({
  head: () => ({ meta: [{ title: 'Record · Zedue' }] }),
  component: RecordRoute,
})

function RecordRoute() {
  const { moduleId, recordId } = Route.useParams()
  return <RecordPage moduleId={moduleId} recordId={recordId} />
}
