import { useEffect, useState, type ReactNode } from 'react'
import { useSettingsStore } from '#/stores/settingsStore'
import { useUiStore } from '#/stores/uiStore'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import { initApp } from '#/stores'
import { useHydrated } from '#/hooks/useData'
import { Toasts, ConfirmHost } from '#/components/ui/Overlays'
import { LoadingScreen } from '#/components/brand/LoadingScreen'
import { RecordDrawer } from '#/components/records/RecordDrawer'
import { NewRecordModal } from '#/components/records/NewRecordModal'
import { CrmDialogHost } from '#/crm/components/CrmDialogHost'
import { cn } from '#/utils/id'
import { Sidebar } from './Sidebar'
import { IconRail } from './IconRail'
import { WorkspaceDialog } from './WorkspaceDialog'
import { Topbar } from './Topbar'
import { CommandPalette } from './CommandPalette'
import { AdvancedSearchModal } from '#/components/search/AdvancedSearchModal'
import { AccountSettingsModal } from '#/components/settings/AccountSettingsModal'
import { usePathname } from './AppLink'
import { GeniusLauncher } from '#/components/studio/GeniusLauncher'
import { useAccountStore } from '#/stores/accountStore'
import { missingSupabaseVars, useAuthStore } from '#/genius/auth/authStore'
import { enterLocalMode, startSync } from '#/crm/sync/engine'
import { DataSyncPanel } from '#/components/sync/DataSyncPanel'
import { SyncBanner } from '#/components/sync/SyncBanner'
import { hydrateStudioLayout } from '#/stores/studioLayoutStore'
import { hydrateTheme } from '#/stores/themeStore'
import { readPref } from '#/utils/legacyKeys'
import { ProtectionHost } from '#/lib/protection'

/** Applies the saved light/dark choice, the brand accent (used for the primary colour) and the density. */
export function ThemeApplier() {
  const brand = useSettingsStore((s) => s.settings.brand)
  useEffect(() => { hydrateTheme() }, [])
  useEffect(() => {
    const el = document.documentElement
    if (brand.primary) el.style.setProperty('--primary', brand.primary)
    el.dataset.density = brand.density
  }, [brand])
  return null
}

/** Boots stores from localStorage on the client; SSR renders only the skeleton. */
export function AppBoot({ children, fallback }: { children: ReactNode; fallback?: ReactNode }) {
  const hydrated = useHydrated()
  const ready = useWorkspaceStore((s) => s.ready)
  useEffect(() => {
    if (hydrated) {
      hydrateStudioLayout()
      initApp()
    }
  }, [hydrated])
  return (
    <>
      <ThemeApplier />
      {hydrated && ready ? children : (fallback ?? <LoadingScreen />)}
      {hydrated && <Toasts />}
      {hydrated && <ConfirmHost />}
      {hydrated && <ProtectionHost />}
    </>
  )
}

export function AppShell({ children }: { children: ReactNode }) {
  const mobileOpen = useUiStore((s) => s.mobileNavOpen)
  const setMobile = useUiStore((s) => s.setMobileNav)
  const newProject = useUiStore((s) => s.newProjectOpen)
  const setNewProject = useUiStore((s) => s.setNewProjectOpen)
  // the desktop sidebar folds down to a narrow icon rail; the choice is remembered in this browser
  const [collapsed, setCollapsedState] = useState(() => {
    try { return readPref('genicrm:sidebar-collapsed') === '1' } catch { return false }
  })
  const setCollapsed = (v: boolean) => {
    setCollapsedState(v)
    try { localStorage.setItem('genicrm:sidebar-collapsed', v ? '1' : '0') } catch { /* not remembered */ }
  }
  const path = usePathname()
  const authStatus = useAuthStore((s) => s.status)
  const refreshAccount = useAccountStore((s) => s.refresh)
  // plan, credits and storage for the sidebar and the account pages
  useEffect(() => { if (authStatus === 'signedIn') void refreshAccount() }, [authStatus, refreshAccount])
  // CRM data: the database when it is there, browser storage (local mode) when it is not
  useEffect(() => {
    if (authStatus === 'signedIn') startSync()
    else if (authStatus === 'unconfigured') enterLocalMode('Accounts are not configured on this site, so data stays in this browser.', missingSupabaseVars())
  }, [authStatus])
  // an owner edit (credits, limits, storage, costs) must reach people who already have the app open: re-read when the tab comes back
  useEffect(() => {
    if (authStatus !== 'signedIn') return
    let last = Date.now()
    const again = () => {
      if (document.visibilityState === 'hidden' || Date.now() - last < 30_000) return
      last = Date.now()
      void refreshAccount()
    }
    document.addEventListener('visibilitychange', again)
    window.addEventListener('focus', again)
    return () => { document.removeEventListener('visibilitychange', again); window.removeEventListener('focus', again) }
  }, [authStatus, refreshAccount])
  // Studio draws its own title bar, so the global top bar steps aside there
  const studio = path === '/genius'
  // Workspace settings is a page of its own with its own menu: no app sidebar or top bar around it
  const settingsPage = path === '/workspace-settings'

  return (
    <div className="flex h-screen min-h-0 bg-app">
      {!settingsPage && (
        <div className="no-print hidden h-screen shrink-0 lg:flex">
          <IconRail />
          {/* the sidebar folds away completely (the navbar button brings it back); the icon rail always stays */}
          <aside aria-label="Sidebar" aria-hidden={collapsed} className={cn('h-screen shrink-0 overflow-hidden border-r border-line bg-side transition-[width] duration-200 ease-out motion-reduce:transition-none', collapsed ? 'w-0 border-r-0' : 'w-[280px]')}>
            <div className="h-full w-[280px]" inert={collapsed}><Sidebar onHide={() => setCollapsed(true)} /></div>
          </aside>
        </div>
      )}
      {mobileOpen && !settingsPage && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/60" onClick={() => setMobile(false)} />
          <div className="slide-in-left absolute inset-y-0 left-0 flex max-w-[92vw] border-r border-line bg-side">
            <IconRail onNavigate={() => setMobile(false)} />
            <aside className="w-[264px] max-w-[calc(92vw-4rem)] border-l border-line bg-side"><Sidebar mobile /></aside>
          </div>
        </div>
      )}
      <div className="relative flex min-w-0 flex-1 flex-col">
        {!studio && !settingsPage && (
          <Topbar
            onToggleSidebar={() => {
              if (window.matchMedia('(min-width: 1024px)').matches) setCollapsed(!collapsed)
              else setMobile(!mobileOpen)
            }}
          />
        )}
        {!studio && !settingsPage && <SyncBanner />}
        <main className={cn('relative z-[1] min-h-0 min-w-0 flex-1', studio || settingsPage ? 'overflow-hidden' : 'scroll-thin overflow-y-auto p-4 sm:p-6')}>{children}</main>
      </div>
      <CommandPalette />
      <AdvancedSearchModal />
      <AccountSettingsModal />
      {!studio && <GeniusLauncher />}
      <RecordDrawer />
      <NewRecordModal />
      <CrmDialogHost />
      <DataSyncPanel />
      <WorkspaceDialog open={newProject} onClose={() => setNewProject(false)} />
    </div>
  )
}
