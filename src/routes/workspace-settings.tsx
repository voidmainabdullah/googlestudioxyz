import { createFileRoute } from '@tanstack/react-router'
import { WorkspaceSettingsPage } from '#/pages/WorkspaceSettingsPage'

/** Workspace settings: a full page with its own left menu. `?section=` picks the page; `checkout=return` is what billing comes back with. */
export const Route = createFileRoute('/workspace-settings')({
  validateSearch: (s: Record<string, unknown>): { section?: string; checkout?: string } => ({
    section: typeof s.section === 'string' ? s.section : undefined,
    checkout: typeof s.checkout === 'string' ? s.checkout : undefined,
  }),
  head: () => ({ meta: [{ title: 'Workspace settings · Zedue' }] }),
  component: WorkspaceSettingsRoute,
})

function WorkspaceSettingsRoute() {
  const { section } = Route.useSearch()
  return <WorkspaceSettingsPage section={section} />
}
