import { beforeEach, describe, expect, it } from 'vitest'
import { ACCOUNT_SECTIONS, EXTRA_PAGES, MAIN_NAV, WORKSPACE_SECTIONS, resolveAccountSection, resolveWorkspaceSection } from '#/services/navService'
import { ICONS } from '#/components/ui/Icon'
import { SHORTCUT_PAGES } from '#/components/layout/sidebar/sidebarItems'
import { defaultLayout, normalizeLayout } from '#/lib/nav/sidebarLayout'
import { useSettingsStore } from '#/stores/settingsStore'
import { useUiStore } from '#/stores/uiStore'
import { resetWorld, WS } from './helpers'

describe('main navigation', () => {
  it('has exactly the agreed pages, in order', () => {
    expect(MAIN_NAV.map((i) => i.label)).toEqual(['Dashboard', 'Modules', 'Workflow', 'Data flow', 'Integration', 'Projects', 'History', 'Templates', 'Create forms'])
    expect(MAIN_NAV[0]!.path).toBe('/overview')
  })
  it('no longer lists Tools, Search, Reports, Analytics or Settings', () => {
    const all = [...MAIN_NAV, ...EXTRA_PAGES].map((i) => i.path)
    for (const gone of ['/tools', '/search', '/reports', '/analytics', '/dashboards', '/views', '/settings']) expect(all).not.toContain(gone)
  })
  it('has no separate Board page: the board is a view inside each module', () => {
    const all = [...MAIN_NAV, ...EXTRA_PAGES, ...SHORTCUT_PAGES].map((i) => i.path)
    expect(all).not.toContain('/board')
    expect(defaultLayout().sections.flatMap((s) => s.items).map((i) => i.target)).not.toContain('/board')
    const saved = { version: 1, sections: [{ id: 'sec_shortcuts', builtin: 'shortcuts', label: 'Shortcuts', items: [{ id: 'itm_board', kind: 'page', target: '/board' }, { id: 'itm_tasks', kind: 'page', target: '/tasks' }] }] }
    expect(normalizeLayout(saved).sections.find((s) => s.builtin === 'shortcuts')!.items.map((i) => i.target)).toEqual(['/tasks'])
  })
  it('only uses icons the icon set knows', () => {
    const names = [...MAIN_NAV, ...EXTRA_PAGES, ...ACCOUNT_SECTIONS, ...WORKSPACE_SECTIONS].map((i) => i.icon)
    for (const n of names) expect(ICONS[n], n).toBeTruthy()
  })
})

describe('settings sections', () => {
  it('moves the dashboard builder, reports, analytics and import/export into Account settings', () => {
    const ids = ACCOUNT_SECTIONS.map((s) => s.id)
    for (const id of ['account', 'preferences', 'security', 'devices', 'dashboard', 'reports', 'analytics', 'import-export']) expect(ids).toContain(id)
  })
  it('gives Workspace settings every page it needs', () => {
    expect(WORKSPACE_SECTIONS.map((s) => s.id)).toEqual(['customization', 'general', 'billing', 'usage', 'people', 'teams', 'instructions', 'files', 'templates', 'announcements', 'privacy', 'audit', 'data', 'integrations'])
  })
  it('falls back to the first section for an unknown id and understands old links', () => {
    expect(resolveAccountSection('nope')).toBe('account')
    expect(resolveAccountSection('reports')).toBe('reports')
    expect(resolveWorkspaceSection(undefined)).toEqual({ id: 'customization' })
    expect(resolveWorkspaceSection('roles')).toEqual({ id: 'people', tab: 'roles' })
    expect(resolveWorkspaceSection('customisation')).toEqual({ id: 'customization' })
    expect(resolveWorkspaceSection('history')).toEqual({ id: 'audit' })
    expect(resolveWorkspaceSection('billing')).toEqual({ id: 'billing' })
  })
})

describe('ui store: popups', () => {
  beforeEach(() => resetWorld())
  it('opens and closes Account settings on a section', () => {
    useUiStore.getState().openSettings('security')
    expect(useUiStore.getState().settingsSection).toBe('security')
    useUiStore.getState().closeSettings()
    expect(useUiStore.getState().settingsSection).toBeNull()
  })
  it('opens Advanced data search with the typed text and closes the palette', () => {
    useUiStore.getState().setCommandOpen(true)
    useUiStore.getState().openAdvancedSearch('acme')
    const s = useUiStore.getState()
    expect(s.commandOpen).toBe(false)
    expect(s.advancedSearch).toEqual({ text: 'acme' })
    s.closeAdvancedSearch()
    expect(useUiStore.getState().advancedSearch).toBeNull()
  })
})

describe('workspace settings storage', () => {
  beforeEach(() => resetWorld())
  it('saves, edits and removes teams', () => {
    const st = useSettingsStore.getState()
    st.saveTeam(WS, { name: 'Sales', memberIds: ['u1'] })
    const [team] = useSettingsStore.getState().settings.teams![WS]!
    st.saveTeam(WS, { id: team!.id, name: 'Sales EMEA', memberIds: ['u1', 'u2'] })
    expect(useSettingsStore.getState().settings.teams![WS]).toEqual([{ id: team!.id, name: 'Sales EMEA', description: undefined, memberIds: ['u1', 'u2'] }])
    st.removeTeam(WS, team!.id)
    expect(useSettingsStore.getState().settings.teams![WS]).toEqual([])
  })
  it('saves announcements newest first and keeps the original date on edit', () => {
    const st = useSettingsStore.getState()
    st.saveAnnouncement(WS, { title: 'A', body: '', pinned: true })
    st.saveAnnouncement(WS, { title: 'B', body: '', pinned: false })
    const list = useSettingsStore.getState().settings.announcements![WS]!
    expect(list.map((a) => a.title)).toEqual(['B', 'A'])
    const a = list[1]!
    st.saveAnnouncement(WS, { id: a.id, title: 'A2', body: 'x', pinned: true })
    const after = useSettingsStore.getState().settings.announcements![WS]!.find((x) => x.id === a.id)!
    expect(after.title).toBe('A2')
    expect(after.createdAt).toBe(a.createdAt)
  })
  it('stores personal and workspace instructions separately', () => {
    const st = useSettingsStore.getState()
    st.setPersonalInstructions('Be brief')
    st.setWorkspaceInstructions(WS, 'Use UK spelling')
    const i = useSettingsStore.getState().settings.instructions!
    expect(i.personal).toBe('Be brief')
    expect(i.workspace?.[WS]).toBe('Use UK spelling')
  })
})
