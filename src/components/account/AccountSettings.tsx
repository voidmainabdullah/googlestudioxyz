import { useEffect, useState, type FormEvent } from 'react'
import type { UserIdentity } from '@supabase/supabase-js'
import { Link } from '@tanstack/react-router'
import { Button } from '#/components/ui/Button'
import { Field, Input } from '#/components/ui/controls'
import { Badge, Notice, Spinner } from '#/components/ui/misc'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { GitHubMark, GoogleMark } from '#/components/auth/AuthShell'
import { StorageMeter } from './StorageMeter'
import { getSupabase, isSupabaseConfigured, linkProvider, listIdentities, missingSupabaseVars, signOut, unlinkProvider, updatePassword, useAuthStore, type OAuthProvider } from '#/genius/auth/authStore'
import { useAccountStore } from '#/stores/accountStore'
import { toast } from '#/utils/toast'

const PROVIDERS: { id: OAuthProvider; label: string; icon: React.ReactNode }[] = [
  { id: 'google', label: 'Google', icon: <GoogleMark /> },
  { id: 'github', label: 'GitHub', icon: <GitHubMark /> },
]

/**
 * The signed-in person's own account pieces, used by the Account settings popup: the profile form, the plan with its cloud storage,
 * the password form and the linked sign-in methods.
 */
export function PlanAndStorage() {
  const account = useAccountStore()
  const d = account.data
  if (account.status === 'setup_required') return <SetupRequired missing={account.missing}>Plan and storage details come from the server.</SetupRequired>
  if (!d) return account.status === 'error' ? <Notice tone="danger">{account.error}</Notice> : <div className="flex items-center gap-2 text-[13px] text-muted"><Spinner size={14} />Loading…</div>
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-[13px]"><span className="text-muted">Current plan</span><Badge>{d.plan.display_name}</Badge></div>
      <StorageMeter used={d.storage.used_bytes} limit={d.storage.limit_bytes} />
      <p className="text-xs text-muted">Cloud storage is for files you upload to your account. Records you create in your CRM stay in this browser. <Link to="/workspace-settings" search={{ section: 'files' }} className="font-medium text-link hover:underline">Manage files</Link></p>
    </div>
  )
}

/** Why there is nothing to show for the account: not connected, or not signed in. Null when the person is signed in. */
export function useAccountGate(): { userId: string; email: string | null; unconfigured?: undefined } | { userId?: undefined; email?: undefined; unconfigured: boolean } {
  const status = useAuthStore((s) => s.status)
  const userId = useAuthStore((s) => s.userId)
  const email = useAuthStore((s) => s.email)
  if (status === 'signedIn' && userId) return { userId, email: email ?? null }
  return { unconfigured: status === 'unconfigured' }
}

export function AccountUnconfigured() {
  return <SetupRequired missing={missingSupabaseVars()}>Accounts are not connected yet, so Zedue is running with local data only.</SetupRequired>
}

export function SignOutButton() {
  return <Button size="sm" icon="LogOut" onClick={() => void signOut()}>Sign out</Button>
}

export function ProfileForm({ userId }: { userId: string }) {
  const [name, setName] = useState('')
  const [saved, setSaved] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    void getSupabase().from('profiles').select('full_name').eq('id', userId).maybeSingle().then(({ data }) => {
      if (!live) return
      setName(data?.full_name ?? '')
      setSaved(data?.full_name ?? '')
      setLoading(false)
    })
    return () => { live = false }
  }, [userId])
  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    const { error } = await getSupabase().from('profiles').update({ full_name: name.trim() || null }).eq('id', userId)
    setBusy(false)
    if (error) return toast.error('Could not save your name', 'Please try again.')
    setSaved(name.trim())
    toast.success('Profile saved')
  }
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
      <Field label="Name" className="min-w-56 flex-1"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} disabled={loading} aria-label="Your name" placeholder="Your name" /></Field>
      <Button type="submit" variant="primary" size="md" disabled={busy || loading || name.trim() === saved}>{busy ? 'Saving…' : 'Save'}</Button>
    </form>
  )
}

export function PasswordForm() {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(undefined)
    if (password.length < 8) return setError('Choose a password with at least 8 characters.')
    if (password !== confirm) return setError('The two passwords do not match.')
    setBusy(true)
    const res = await updatePassword(password)
    setBusy(false)
    if (!res.ok) return setError(res.message)
    setPassword('')
    setConfirm('')
    toast.success('Password updated')
  }
  return (
    <form onSubmit={submit} className="max-w-sm space-y-3" noValidate>
      {error && <div role="alert"><Notice tone="danger">{error}</Notice></div>}
      <Field label="New password" hint="At least 8 characters."><Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-label="New password" /></Field>
      <Field label="Confirm new password"><Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="Confirm new password" /></Field>
      <Button type="submit" variant="primary" size="md" disabled={busy || !password}>{busy ? 'Updating…' : 'Update password'}</Button>
    </form>
  )
}

export function Identities() {
  const [list, setList] = useState<UserIdentity[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string>()
  const load = () => { void listIdentities().then(setList).catch(() => setList([])) }
  useEffect(load, [])
  if (!isSupabaseConfigured()) return null
  if (!list) return <div className="flex items-center gap-2 text-[13px] text-muted"><Spinner size={14} />Loading…</div>
  const has = (p: string) => list.find((i) => i.provider === p)
  return (
    <div className="space-y-2">
      {error && <div role="alert"><Notice tone="danger">{error}</Notice></div>}
      <div className="flex items-center gap-3 rounded-lg border border-line px-3 py-2.5 text-[13px]">
        <span className="w-5 text-center text-muted">@</span><span className="flex-1">Email and password</span>
        {has('email') ? <Badge color="#34a853">Connected</Badge> : <span className="text-xs text-muted">Set a password above to enable</span>}
      </div>
      {PROVIDERS.map((p) => {
        const id = has(p.id)
        return (
          <div key={p.id} className="flex items-center gap-3 rounded-lg border border-line px-3 py-2.5 text-[13px]">
            <span className="grid w-5 place-items-center">{p.icon}</span><span className="flex-1">{p.label}</span>
            {id ? (
              <Button size="xs" disabled={list.length < 2 || busy === p.id} onClick={async () => { setBusy(p.id); setError(undefined); const r = await unlinkProvider(id); setBusy(null); if (r.ok) { toast.success(`${p.label} disconnected`); load() } else setError(r.message) }}>Disconnect</Button>
            ) : (
              <Button size="xs" disabled={busy === p.id} onClick={async () => { setBusy(p.id); setError(undefined); const r = await linkProvider(p.id); if (!r.ok) { setBusy(null); setError(r.message) } }}>Connect</Button>
            )}
          </div>
        )
      })}
    </div>
  )
}
