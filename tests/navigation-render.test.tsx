import type { ReactElement } from 'react'
import { renderToString } from 'react-dom/server'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import { beforeEach, describe, expect, it } from 'vitest'
import { Sidebar } from '#/components/layout/Sidebar'
import { IconRail, RAIL_ITEMS, railActive } from '#/components/layout/IconRail'
import { AccountPane, DevicesPane, PersonalInstructionsPane, PreferencesPane, SecurityPane } from '#/components/settings/AccountPanes'
import { OverviewPage } from '#/pages/OverviewPage'
import { WorkspaceSettingsPage } from '#/pages/WorkspaceSettingsPage'
import { WORKSPACE_SECTIONS } from '#/services/navService'
import { resetWorld } from './helpers'

/** Renders a component inside a real (memory) router, so links and navigation hooks work as in the app. */
async function render(el: ReactElement, url = '/') {
  const root = createRootRoute({ component: Outlet })
  const index = createRoute({ getParentRoute: () => root, path: '$', component: () => el })
  const router = createRouter({ routeTree: root.addChildren([index]), history: createMemoryHistory({ initialEntries: [url] }) })
  await router.load()
  return renderToString(<RouterProvider router={router} />)
}

beforeEach(() => resetWorld())

describe('the redesigned sidebar', () => {
  it('shows Home, quick items and the Spaces / Channels / Direct Messages sections', async () => {
    const html = await render(<Sidebar />, '/overview')
    for (const t of ['Home', 'Meetings', 'My Tasks', 'AI Chats', 'Spaces', 'Channels', 'Direct Messages']) expect(html, t).toContain(t)
    for (const t of ['New chat', 'New space', 'New channel', 'New message']) expect(html, t).toContain(t)
    expect(html).not.toMatch(/Phone|Video/)
  })
  it('keeps an icon rail with every top-level destination, and Labs / Invite / Upgrade pinned', async () => {
    const html = await render(<IconRail />, '/overview')
    for (const t of ['Home', 'Planner', 'AI', 'Teams', 'Dashboard', 'Goals', 'More', 'Labs', 'Invite', 'Upgrade']) expect(html, t).toContain(t)
    expect(html).not.toMatch(/Calls?\b/)
    expect(RAIL_ITEMS.map((i) => i.label)).toEqual(['Home', 'Planner', 'AI', 'Teams', 'Dashboard', 'Goals'])
  })
  it('highlights exactly one rail item for the current page', () => {
    for (const item of RAIL_ITEMS) {
      const hits = RAIL_ITEMS.filter((o) => railActive(item.to, o))
      expect(hits.map((h) => h.label), item.label).toEqual([item.label])
    }
  })
})

describe('settings content renders', () => {
  it('draws every Account settings pane', async () => {
    for (const el of [<AccountPane />, <PreferencesPane />, <PersonalInstructionsPane />, <SecurityPane />, <DevicesPane />]) {
      const html = await render(el)
      expect(html.length).toBeGreaterThan(100)
    }
  })
  it('draws every Workspace settings section as a full page with its own menu', async () => {
    for (const s of WORKSPACE_SECTIONS) {
      const html = await render(<WorkspaceSettingsPage section={s.id} />, `/workspace-settings`)
      expect(html, s.id).toContain('Workspace settings')
      expect(html, s.id).toContain('Back to app')
      for (const other of WORKSPACE_SECTIONS) expect(html, `${s.id}/${other.id}`).toContain(other.label.replace('&', '&amp;'))
    }
  })
  it('lets an old roles link open People on the Roles tab', async () => {
    const html = await render(<WorkspaceSettingsPage section="roles" />)
    expect(html).toContain('Roles')
  })
})

describe('dashboard page', () => {
  it('is the one dashboard: no section overview blocks', async () => {
    const html = await render(<OverviewPage />, '/overview')
    expect(html).toContain('Good ')
    for (const gone of ['Quick add', 'Recent items', 'Open tasks', 'Active workflows']) expect(html).not.toContain(gone)
  })
})
