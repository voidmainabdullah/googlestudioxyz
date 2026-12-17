import { createFileRoute } from '@tanstack/react-router'
import { PlannerCalendarPage } from '#/pages/planner/PlannerCalendarPage'

export const Route = createFileRoute('/planner')({
  head: () => ({ meta: [{ title: 'Planner calendar · Zedue' }] }),
  component: PlannerCalendarPage,
})
