import { useEffect, useState } from 'react'
import { format } from 'date-fns'
import { useCurrentUser, usePerms, useRoles } from '#/hooks/useData'
import { useSaveStatus, flushAll } from '#/stores'
import { useSettingsStore } from '#/stores/settingsStore'
import { useUserStore } from '#/stores/userStore'
import { useTheme, type ThemePref } from '#/stores/themeStore'
import { useAccountStore } from '#/stores/accountStore'
import { useUiStore } from '#/stores/uiStore'
import { KEYS, storageUsage } from '#/services/storage/storageService'
import { formatBytes } from '#/utils/fieldTypes'
import { toast } from '#/utils/toast'
import { Button } from '#/components/ui/Button'
import { Select, Textarea } from '#/components/ui/controls'
import { Avatar, Badge, Segmented } from '#/components/ui/misc'
import { Icon } from '#/components/ui/Icon'
import { AccountUnconfigured, Identities, PasswordForm, PlanAndStorage, ProfileForm, SignOutButton, useAccountGate } from '#/components/account/AccountSettings'
import { AppLink } from '#/components/layout/AppLink'
import { SettingsCard, SettingsHeading, SettingsPanel, SettingsRow } from './ui'

const SHORTCUTS = [['Ctrl/⌘ + K', 'Open search and the command palette'], ['Ctrl/⌘ + Enter', 'In search: open Advanced data search'], ['Esc', 'Close dialogs, drawers and menus'], ['Enter', 'Confirm in name and rename dialogs'], ['Tab / Shift+Tab', 'Move between controls']]

const KEY_LABEL: Record<string, string> = {
  [KEYS.workspaces]: 'Workspaces', [KEYS.modules]: 'Modules & fields', [KEYS.records]: 'Records', [KEYS.templates]: 'Saved templates', [KEYS.forms]: 'Forms', [KEYS.views]: 'Views',
  [KEYS.dashboards]: 'Dashboards', [KEYS.workflows]: 'Workflows', [KEYS.workflowRuns]: 'Workflow run log', [KEYS.settings]: 'Settings & navigation', [KEYS.users]: 'Team', [KEYS.roles]: 'Roles', [KEYS.activities]: 'Activity log',
}

/** The first page: who you are, who you are acting as in this browser, and your plan. */
export function AccountPane() {
  const gate = useAccountGate()
  const user = useCurrentUser()
  const roles = useRoles()
  const users = useUserStore((s) => s.users)
  const updateUser = useUserStore((s) => s.updateUser)
  const setCurrentUser = useSettingsStore((s) => s.setCurrentUser)
  const plan = useAccountStore((s) => s.data?.plan.display_name)
  const role = roles.find((r) => r.id === user?.roleId)
  return (
    <>
      <SettingsHeading title="Profile" description="Control how you appear in Zedue." />
      {gate.userId ? (
        <SettingsCard>
          <SettingsRow title="Name" description="The name shown on your account."><ProfileForm userId={gate.userId} /></SettingsRow>
          <SettingsRow title="Email" description="Your email address associated with your account."><span className="text-[13px]">{gate.email}</span></SettingsRow>
          <SettingsRow title="Plan" description="What your account includes."><Badge>{plan ?? 'Loading…'}</Badge><AppLink to="/workspace-settings?section=billing" className="text-[13px] font-medium text-link hover:underline">Plan & billing</AppLink></SettingsRow>
        </SettingsCard>
      ) : gate.unconfigured ? <SettingsPanel><AccountUnconfigured /></SettingsPanel> : null}

      <SettingsHeading title="Working in this browser" description="Roles tidy the interface for the person using it. They are not server-side security." />
      <SettingsCard>
        <SettingsRow title="Acting as" description="Pick the team member whose permissions apply right now.">
          <div className="flex items-center gap-2"><Avatar name={user?.name ?? '?'} color={user?.color} size={26} />
            <div className="w-52"><Select aria-label="Acting as" value={user?.id ?? ''} onChange={(e) => setCurrentUser(e.target.value)}>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></div>
          </div>
        </SettingsRow>
        <SettingsRow title="Role" description={role?.description ?? 'What this team member can do.'}>
          <div className="w-52"><Select aria-label="Role" value={user?.roleId ?? ''} disabled={!user} onChange={(e) => user && updateUser(user.id, { roleId: e.target.value })}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></div>
        </SettingsRow>
      </SettingsCard>

      {gate.userId && (
        <>
          <SettingsHeading title="Plan & cloud storage" description="Files you upload to your account." />
          <SettingsPanel><PlanAndStorage /></SettingsPanel>
          <SettingsHeading title="Session" />
          <SettingsCard><SettingsRow title="Sign out" description="End your session on this device."><SignOutButton /></SettingsRow></SettingsCard>
        </>
      )}
    </>
  )
}

export function PreferencesPane() {
  const pref = useTheme((s) => s.pref)
  const setPref = useTheme((s) => s.setPref)
  const density = useSettingsStore((s) => s.settings.brand.density)
  const setBrand = useSettingsStore((s) => s.setBrand)
  const can = usePerms().can('accessSettings')
  return (
    <>
      <SettingsHeading title="Appearance" description="How Zedue looks on this device." />
      <SettingsCard>
        <SettingsRow title="Theme" description="Light, dark, or follow your system.">
          <Segmented<ThemePref> value={pref} onChange={setPref} options={[{ id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }, { id: 'system', label: 'System' }]} />
        </SettingsRow>
        <SettingsRow title="Density" description={can ? 'Compact fits more rows on screen.' : 'Your role cannot change the density.'}>
          <Segmented<'comfortable' | 'compact'> value={density} onChange={(v) => can && setBrand({ density: v })} options={[{ id: 'comfortable', label: 'Comfortable' }, { id: 'compact', label: 'Compact' }]} />
        </SettingsRow>
      </SettingsCard>
      <SettingsHeading title="Keyboard shortcuts" />
      <SettingsCard>
        {SHORTCUTS.map(([k, d]) => <SettingsRow key={k} title={d}><kbd className="rounded-md border border-line bg-subtle px-2 py-0.5 font-mono text-xs">{k}</kbd></SettingsRow>)}
      </SettingsCard>
    </>
  )
}

/** Standing instructions that belong to the person, kept on this device. */
export function PersonalInstructionsPane() {
  const saved = useSettingsStore((s) => s.settings.instructions?.personal ?? '')
  const set = useSettingsStore((s) => s.setPersonalInstructions)
  const [text, setText] = useState(saved)
  useEffect(() => setText(saved), [saved])
  return (
    <>
      <SettingsHeading title="Personal instructions" description="How you like to work. Kept on this device and applied to nothing else." />
      <SettingsPanel>
        <Textarea aria-label="Personal instructions" value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} className="min-h-[180px]" placeholder="e.g. Keep field names short. Use British spelling. Prefer kanban boards for pipelines." />
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="text-xs text-muted tabular-nums">{text.length} / 2000</span>
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" disabled={text === saved} onClick={() => setText(saved)}>Reset</Button>
            <Button size="sm" variant="primary" disabled={text === saved} onClick={() => { set(text.trim()); toast.success('Instructions saved') }}>Save</Button>
          </div>
        </div>
      </SettingsPanel>
    </>
  )
}

export function SecurityPane() {
  const gate = useAccountGate()
  return (
    <>
      <SettingsHeading title="Password" description="Choose a strong password you do not use anywhere else." />
      {gate.userId ? <SettingsPanel><PasswordForm /></SettingsPanel> : <SettingsPanel>{gate.unconfigured ? <AccountUnconfigured /> : <p className="text-[13px] text-muted">Sign in to manage your password.</p>}</SettingsPanel>}
      {gate.userId && (
        <>
          <SettingsHeading title="Sign-in methods" description="Connect Google or GitHub to sign in to this same account. You must keep at least one method." />
          <SettingsPanel><Identities /></SettingsPanel>
        </>
      )}
    </>
  )
}

function describeDevice() {
  if (typeof navigator === 'undefined') return { browser: 'Unknown', os: 'Unknown' }
  const ua = navigator.userAgent
  const browser = /Edg\//.test(ua) ? 'Microsoft Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Unknown system'
  return { browser, os }
}

/** This device, what Zedue has saved on it, and the apps connected to it. */
export function DevicesPane() {
  const save = useSaveStatus()
  const integrations = useSettingsStore((s) => s.settings.integrations)
  const closeSettings = useUiStore((s) => s.closeSettings)
  const [usage, setUsage] = useState(() => storageUsage())
  const [device, setDevice] = useState({ browser: 'Browser', os: '' })
  useEffect(() => setDevice(describeDevice()), [])
  const maxBytes = Math.max(1, ...Object.values(usage.perKey))
  const persisted = typeof navigator !== 'undefined' && 'storage' in navigator
  return (
    <>
      <SettingsHeading title="This device" description="Your records are saved in this browser, privately." />
      <SettingsCard>
        <SettingsRow title="Browser" description="What you are using right now."><span className="flex items-center gap-2 text-[13px]"><Icon name="MonitorSmartphone" size={15} className="text-muted" />{device.browser} on {device.os}</span><Badge color="#34a853">This device</Badge></SettingsRow>
        <SettingsRow title="Saving" description={save.failed ? 'The last save failed. Storage may be full or blocked.' : save.pending ? 'Saving your latest changes…' : save.savedAt ? `Everything saved at ${format(save.savedAt, 'HH:mm:ss')}.` : 'Changes save automatically a moment after you make them.'}>
          <Button size="sm" icon="Save" onClick={() => { flushAll(); setUsage(storageUsage()); toast.success('Everything is saved') }}>Save now</Button>
        </SettingsRow>
        {persisted && (
          <SettingsRow title="Keep my data" description="Ask the browser not to clear Zedue's cached data when space runs low.">
            <Button size="sm" icon="Shield" onClick={async () => { try { const ok = await navigator.storage.persist(); if (ok) toast.success('Storage marked persistent'); else toast.info('The browser declined', 'It may still keep your data; this is its decision.') } catch { toast.error('Not available in this browser') } }}>Make persistent</Button>
          </SettingsRow>
        )}
      </SettingsCard>

      <SettingsHeading title="Saved on this device" description={`${formatBytes(usage.bytes)} of roughly 5 MB of browser storage. Attached files are stored separately.`} action={<Button size="xs" icon="RefreshCw" onClick={() => setUsage(storageUsage())}>Refresh</Button>} />
      <SettingsPanel>
        <ul className="space-y-1.5">
          {Object.entries(usage.perKey).sort((a, b) => b[1] - a[1]).map(([k, bytes]) => (
            <li key={k} className="grid grid-cols-[130px_1fr_64px] items-center gap-3 text-xs sm:grid-cols-[170px_1fr_70px]">
              <span className="truncate">{KEY_LABEL[k] ?? k}</span>
              <span className="h-2 overflow-hidden rounded-full bg-subtle"><span className="block h-full rounded-full bg-primary" style={{ width: `${Math.max(2, (bytes / maxBytes) * 100)}%` }} /></span>
              <span className="text-right text-muted tabular-nums">{formatBytes(bytes)}</span>
            </li>
          ))}
        </ul>
      </SettingsPanel>

      <SettingsHeading title="Connected apps" description="Webhooks and APIs that receive events from your workspace." />
      <SettingsCard>
        {integrations.length === 0 ? (
          <SettingsRow title="No apps connected" description="Send record events to other tools."><AppLink to="/integrations" onClick={closeSettings} className="text-[13px] font-medium text-link hover:underline">Open integrations</AppLink></SettingsRow>
        ) : integrations.map((i) => (
          <SettingsRow key={i.id} title={i.name} description={`${i.type === 'webhook' ? 'Webhook' : 'API'} · ${i.events.length} event${i.events.length === 1 ? '' : 's'}`}><Badge color={i.enabled ? '#34a853' : undefined}>{i.enabled ? 'On' : 'Off'}</Badge></SettingsRow>
        ))}
        {integrations.length > 0 && <SettingsRow title="Manage connected apps"><AppLink to="/integrations" onClick={closeSettings} className="text-[13px] font-medium text-link hover:underline">Open integrations</AppLink></SettingsRow>}
      </SettingsCard>
    </>
  )
}