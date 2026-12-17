import { useEffect, useState } from 'react'
import { format, formatDistanceToNow } from 'date-fns'
import type { Announcement, Team, Workspace } from '#/types'
import { useCurrentUser, usePerms, useUsers, useWorkspace, useWsId } from '#/hooks/useData'
import { useSettingsStore } from '#/stores/settingsStore'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import { flushAll } from '#/stores'
import { deleteWorkspace } from '#/services/workspaceService'
import { DATA_KEYS, KEYS, removeKey } from '#/services/storage/storageService'
import { confirmDialog, toast } from '#/utils/toast'
import { signOut } from '#/genius/auth/authStore'
import { WorkspaceDialog } from '#/components/layout/WorkspaceDialog'
import { AppLink } from '#/components/layout/AppLink'
import { Button } from '#/components/ui/Button'
import { Modal } from '#/components/ui/Modal'
import { Checkbox, Field, Input, Switch, Textarea } from '#/components/ui/controls'
import { Avatar, Badge, EmptyState, Notice, Segmented } from '#/components/ui/misc'
import { Icon } from '#/components/ui/Icon'
import { SettingsCard, SettingsHeading, SettingsPanel, SettingsRow } from '#/components/settings/ui'
import { RolesPage } from '#/pages/RolesPage'
import { TeamPage } from '#/pages/TeamPage'

/** General: the workspaces of this account, and the details of each. */
export function GeneralPane() {
  const workspaces = useWorkspaceStore((s) => s.workspaces)
  const current = useWorkspace()
  const setCurrent = useWorkspaceStore((s) => s.setCurrent)
  const can = usePerms().can('accessSettings')
  const [dialog, setDialog] = useState<Workspace | 'new' | null>(null)
  const remove = async (w: Workspace) => {
    if (workspaces.length <= 1) return toast.error('You need at least one workspace')
    const ok = await confirmDialog({ title: `Delete workspace “${w.name}”?`, message: 'All of its modules, records, forms, views, dashboards and workflows are permanently deleted.', confirmLabel: 'Delete workspace', danger: true, requireText: w.name })
    if (ok && deleteWorkspace(w.id)) toast.success('Workspace deleted')
  }
  return (
    <>
      <SettingsHeading title="General" description="Your workspaces and what each one is called." action={can ? <Button size="sm" variant="primary" icon="Plus" onClick={() => setDialog('new')}>New workspace</Button> : undefined} />
      {!can && <div className="mb-4"><Notice>Your role can view settings but not change them.</Notice></div>}
      <SettingsCard>
        {workspaces.map((w) => (
          <div key={w.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
            <span className="flex size-9 items-center justify-center rounded-lg border border-line bg-subtle text-muted"><Icon name={w.icon} size={17} /></span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[14px] font-medium">{w.name}{w.id === current?.id && <Badge color="#34a853">Current</Badge>}</div>
              {w.description && <div className="truncate text-xs text-muted">{w.description}</div>}
            </div>
            {w.id !== current?.id && <Button size="xs" onClick={() => { setCurrent(w.id); toast.info(`Switched to ${w.name}`) }}>Switch</Button>}
            {can && <Button size="xs" onClick={() => setDialog(w)}>Edit</Button>}
            {can && <Button size="xs" variant="ghost" disabled={workspaces.length <= 1} onClick={() => void remove(w)}>Delete</Button>}
          </div>
        ))}
      </SettingsCard>
      {dialog && <WorkspaceDialog open onClose={() => setDialog(null)} workspace={dialog === 'new' ? undefined : dialog} />}
    </>
  )
}

/** People: the members of the workspace and, under Roles, what each role may do (new roles are added here). */
export function PeoplePane({ initialTab }: { initialTab?: string }) {
  const [tab, setTab] = useState<'members' | 'roles'>(initialTab === 'roles' ? 'roles' : 'members')
  useEffect(() => setTab(initialTab === 'roles' ? 'roles' : 'members'), [initialTab])
  return (
    <>
      <div className="mb-5"><Segmented<'members' | 'roles'> value={tab} onChange={setTab} options={[{ id: 'members', label: 'Members', icon: 'Users' }, { id: 'roles', label: 'Roles & permissions', icon: 'Lock' }]} /></div>
      {tab === 'members' ? <TeamPage /> : <RolesPage />}
    </>
  )
}

function TeamDialog({ ws, team, onClose }: { ws: string; team: Team | 'new'; onClose: () => void }) {
  const users = useUsers()
  const editing = team === 'new' ? null : team
  const [name, setName] = useState(editing?.name ?? '')
  const [description, setDescription] = useState(editing?.description ?? '')
  const [members, setMembers] = useState<string[]>(editing?.memberIds ?? [])
  const [error, setError] = useState('')
  const existing = useSettingsStore((s) => s.settings.teams?.[ws] ?? [])
  const save = () => {
    const n = name.trim()
    if (!n) return setError('Give the team a name')
    if (existing.some((t) => t.name.toLowerCase() === n.toLowerCase() && t.id !== editing?.id)) return setError('Another team already has that name')
    useSettingsStore.getState().saveTeam(ws, { id: editing?.id, name: n, description: description.trim() || undefined, memberIds: members })
    toast.success(editing ? 'Team updated' : 'Team created')
    onClose()
  }
  return (
    <Modal open onClose={onClose} title={editing ? 'Edit team' : 'New team'} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}>{editing ? 'Save' : 'Create team'}</Button></>}>
      <div className="space-y-4">
        <Field label="Name" required><Input autoFocus value={name} onChange={(e) => { setName(e.target.value); setError('') }} maxLength={60} placeholder="e.g. Sales" /></Field>
        <Field label="Description"><Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={140} placeholder="What this team does" /></Field>
        <Field label="Members">
          {users.length === 0 ? <p className="text-xs text-muted">Add members under People first.</p> : (
            <ul className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-line p-1.5">
              {users.map((u) => (
                <li key={u.id} className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-subtle">
                  <Checkbox checked={members.includes(u.id)} onChange={(v) => setMembers((m) => (v ? [...m, u.id] : m.filter((x) => x !== u.id)))} aria-label={`${u.name} in this team`} />
                  <Avatar name={u.name} color={u.color} size={22} /><span className="min-w-0 flex-1 truncate text-[13px]">{u.name}</span>
                </li>
              ))}
            </ul>
          )}
        </Field>
        {error && <p className="text-xs text-danger" role="alert">{error}</p>}
      </div>
    </Modal>
  )
}

/** Teams: named groups of the workspace's members. */
export function TeamsPane() {
  const ws = useWsId()
  const teams = useSettingsStore((s) => s.settings.teams?.[ws]) ?? []
  const users = useUsers()
  const can = usePerms().can('accessSettings')
  const [dialog, setDialog] = useState<Team | 'new' | null>(null)
  const remove = async (t: Team) => {
    if (await confirmDialog({ title: `Delete team “${t.name}”?`, message: 'The people in it are not removed from the workspace.', confirmLabel: 'Delete team', danger: true })) {
      useSettingsStore.getState().removeTeam(ws, t.id)
      toast.success('Team deleted')
    }
  }
  return (
    <>
      <SettingsHeading title="Teams" description="Group the people in this workspace, for example by department." action={can ? <Button size="sm" variant="primary" icon="Plus" onClick={() => setDialog('new')}>New team</Button> : undefined} />
      {teams.length === 0 ? (
        <EmptyState icon="UsersRound" title="No teams yet" description="Create a team and choose who belongs to it." action={can ? <Button variant="primary" icon="Plus" onClick={() => setDialog('new')}>New team</Button> : undefined} />
      ) : (
        <SettingsCard>
          {teams.map((t) => {
            const people = t.memberIds.map((id) => users.find((u) => u.id === id)).filter((u): u is NonNullable<typeof u> => !!u)
            return (
              <SettingsRow key={t.id} title={t.name} description={t.description || `${people.length} member${people.length === 1 ? '' : 's'}`}>
                <div className="flex -space-x-1.5">{people.slice(0, 5).map((u) => <span key={u.id} className="rounded-full ring-2 ring-surface"><Avatar name={u.name} color={u.color} size={24} /></span>)}</div>
                {people.length > 5 && <span className="text-xs text-muted">+{people.length - 5}</span>}
                {can && <Button size="xs" onClick={() => setDialog(t)}>Edit</Button>}
                {can && <Button size="xs" variant="ghost" onClick={() => void remove(t)} aria-label={`Delete ${t.name}`}>Delete</Button>}
              </SettingsRow>
            )
          })}
        </SettingsCard>
      )}
      {dialog && <TeamDialog ws={ws} team={dialog} onClose={() => setDialog(null)} />}
    </>
  )
}

/** Standing instructions for the open workspace. */
export function InstructionsPane() {
  const ws = useWsId()
  const workspace = useWorkspace()
  const saved = useSettingsStore((s) => s.settings.instructions?.workspace?.[ws] ?? '')
  const set = useSettingsStore((s) => s.setWorkspaceInstructions)
  const can = usePerms().can('accessSettings')
  const [text, setText] = useState(saved)
  useEffect(() => setText(saved), [saved, ws])
  return (
    <>
      <SettingsHeading title="Instructions" description={`Standing instructions for ${workspace?.name ?? 'this workspace'}: terms, tone, rules everyone should follow.`} />
      <SettingsPanel>
        <Textarea aria-label="Workspace instructions" value={text} disabled={!can} maxLength={4000} onChange={(e) => setText(e.target.value)} className="min-h-[220px]" placeholder="e.g. We call customers “clients”. Amounts are in GBP. Every deal needs an owner." />
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="text-xs text-muted tabular-nums">{text.length} / 4000{!can && ' · your role cannot edit this'}</span>
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" disabled={!can || text === saved} onClick={() => setText(saved)}>Reset</Button>
            <Button size="sm" variant="primary" disabled={!can || text === saved} onClick={() => { set(ws, text.trim()); toast.success('Instructions saved') }}>Save</Button>
          </div>
        </div>
      </SettingsPanel>
    </>
  )
}

function AnnouncementDialog({ ws, item, onClose }: { ws: string; item: Announcement | 'new'; onClose: () => void }) {
  const editing = item === 'new' ? null : item
  const [title, setTitle] = useState(editing?.title ?? '')
  const [body, setBody] = useState(editing?.body ?? '')
  const [pinned, setPinned] = useState(editing?.pinned ?? true)
  const [error, setError] = useState('')
  const save = () => {
    if (!title.trim()) return setError('Give the announcement a title')
    useSettingsStore.getState().saveAnnouncement(ws, { id: editing?.id, title: title.trim(), body: body.trim(), pinned })
    toast.success(editing ? 'Announcement updated' : 'Announcement posted')
    onClose()
  }
  return (
    <Modal open onClose={onClose} title={editing ? 'Edit announcement' : 'New announcement'} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}>{editing ? 'Save' : 'Post'}</Button></>}>
      <div className="space-y-4">
        <Field label="Title" required><Input autoFocus value={title} onChange={(e) => { setTitle(e.target.value); setError('') }} maxLength={90} placeholder="e.g. Quarter-end close on Friday" /></Field>
        <Field label="Message"><Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={600} className="min-h-[120px]" placeholder="Details everyone should know" /></Field>
        <Switch checked={pinned} onChange={setPinned} label="Pin to the top of the dashboard" />
        {error && <p className="text-xs text-danger" role="alert">{error}</p>}
      </div>
    </Modal>
  )
}

/** Announcements: notes to the workspace; the pinned ones show at the top of the dashboard. */
export function AnnouncementsPane() {
  const ws = useWsId()
  const list = useSettingsStore((s) => s.settings.announcements?.[ws]) ?? []
  const can = usePerms().can('accessSettings')
  const [dialog, setDialog] = useState<Announcement | 'new' | null>(null)
  const remove = async (a: Announcement) => {
    if (await confirmDialog({ title: `Delete “${a.title}”?`, confirmLabel: 'Delete', danger: true })) useSettingsStore.getState().removeAnnouncement(ws, a.id)
  }
  return (
    <>
      <SettingsHeading title="Announcements" description="Notes for everyone in this workspace. Pinned ones appear at the top of the dashboard." action={can ? <Button size="sm" variant="primary" icon="Plus" onClick={() => setDialog('new')}>New announcement</Button> : undefined} />
      {list.length === 0 ? (
        <EmptyState icon="Megaphone" title="No announcements" description="Post a note and pin it to the dashboard." action={can ? <Button variant="primary" icon="Plus" onClick={() => setDialog('new')}>New announcement</Button> : undefined} />
      ) : (
        <SettingsCard>
          {list.map((a) => (
            <SettingsRow key={a.id} title={<span className="flex items-center gap-2">{a.title}{a.pinned && <Badge>Pinned</Badge>}</span>} description={<>{a.body && <span className="line-clamp-2">{a.body}</span>}<span className="text-xs text-muted-2">{formatDistanceToNow(new Date(a.createdAt), { addSuffix: true })}</span></>}>
              {can && <Switch checked={a.pinned} onChange={(v) => useSettingsStore.getState().saveAnnouncement(ws, { ...a, pinned: v })} label="Pinned" />}
              {can && <Button size="xs" onClick={() => setDialog(a)}>Edit</Button>}
              {can && <Button size="xs" variant="ghost" onClick={() => void remove(a)} aria-label={`Delete ${a.title}`}>Delete</Button>}
            </SettingsRow>
          ))}
        </SettingsCard>
      )}
      {dialog && <AnnouncementDialog ws={ws} item={dialog} onClose={() => setDialog(null)} />}
    </>
  )
}

/** Privacy & Security: where the data lives, the last backup, signing out, and erasing everything on this device. */
export function PrivacyPane() {
  const lastBackupAt = useSettingsStore((s) => s.settings.lastBackupAt)
  const user = useCurrentUser()
  const can = usePerms().can('accessSettings')
  const reset = async () => {
    const ok = await confirmDialog({ title: 'Erase ALL GeniCRM data?', message: 'This deletes every workspace, record, file and setting stored in this browser and starts fresh. It cannot be undone — download a backup first.', confirmLabel: 'Erase everything', danger: true, requireText: 'ERASE' })
    if (!ok) return
    flushAll()
    DATA_KEYS.forEach(removeKey)
    removeKey(KEYS.version)
    try { window.indexedDB.deleteDatabase('xcrm-files') } catch { /* ignore */ }
    window.location.assign('/')
  }
  return (
    <>
      <SettingsHeading title="Privacy & Security" description="Where your data lives and what protects it." />
      <SettingsCard>
        <SettingsRow title="Records and settings" description="Stored in this browser, under your account. Nothing here is shared with other people or devices." />
        <SettingsRow title="Uploaded files" description="Stored privately in your account's cloud storage, and only visible to you."><AppLink to="/workspace-settings?section=files" className="text-[13px] font-medium text-link hover:underline">Cloud files</AppLink></SettingsRow>
        <SettingsRow title="Roles" description={`Roles tidy the interface for whoever is using it${user ? ` (now: ${user.name})` : ''}. They are not server-side security, so anyone with this browser can switch roles.`}><AppLink to="/workspace-settings?section=people" className="text-[13px] font-medium text-link hover:underline">People & roles</AppLink></SettingsRow>
        <SettingsRow title="Last backup" description={lastBackupAt ? `Backed up ${format(new Date(lastBackupAt), 'PPp')}.` : 'You have not downloaded a backup yet.'}><AppLink to="/workspace-settings?section=data" className="text-[13px] font-medium text-link hover:underline">Back up now</AppLink></SettingsRow>
        <SettingsRow title="Sign out" description="End your session on this device."><Button size="sm" icon="LogOut" onClick={() => void signOut()}>Sign out</Button></SettingsRow>
      </SettingsCard>
      {can && (
        <>
          <SettingsHeading title="Danger zone" />
          <SettingsCard danger>
            <SettingsRow title="Erase all data on this device" description="Delete every workspace, record and file GeniCRM stored in this browser and return to a fresh start."><Button variant="danger" icon="Trash2" onClick={() => void reset()}>Erase all data</Button></SettingsRow>
          </SettingsCard>
        </>
      )}
    </>
  )
}
