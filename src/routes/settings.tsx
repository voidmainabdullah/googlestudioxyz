import { useEffect } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { resolveAccountSection } from '#/services/navService'
import { useUiStore } from '#/stores/uiStore'
import { OverviewPage } from '#/pages/OverviewPage'

/**
 * /settings opens the Account settings popup (see components/settings/AccountSettingsModal): `?section=` picks the page of it.
 * The dashboard sits behind the popup, and closing the popup returns to /overview.
 */
export const Route = createFileRoute('/settings')({
  validateSearch: (s: Record<string, unknown>): { section?: string } => ({ section: typeof s.section === 'string' ? s.section : undefined }),
  head: () => ({ meta: [{ title: 'Account settings · Zedue' }] }),
  component: SettingsRoute,
})

function SettingsRoute() {
  const { section } = Route.useSearch()
  const id = resolveAccountSection(section)
  useEffect(() => {
    useUiStore.getState().openSettings(id)
  }, [id])
  return <OverviewPage />
}
