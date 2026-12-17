import { useEffect, useState, type FormEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '#/components/ui/Button'
import { Field, Input } from '#/components/ui/controls'
import { Notice } from '#/components/ui/misc'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { AuthShell } from '#/components/auth/AuthShell'
import { getSupabase, isSupabaseConfigured, missingSupabaseVars, requestPasswordReset, updatePassword } from '#/genius/auth/authStore'
import { useHydrated } from '#/hooks/useData'

export function ForgotPasswordPage() {
  const hydrated = useHydrated()
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [sent, setSent] = useState(false)

  if (hydrated && !isSupabaseConfigured()) return <AuthShell title="Reset your password"><SetupRequired missing={missingSupabaseVars()}>Password reset is not connected yet.</SetupRequired></AuthShell>

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(undefined)
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError('Enter a valid email address.')
    setBusy(true)
    const res = await requestPasswordReset(email)
    setBusy(false)
    if (res.ok) setSent(true)
    else setError(res.message)
  }

  return (
    <AuthShell title="Reset your password" subtitle="Enter your email and we will send you a link to choose a new password." footer={<Link to="/login" className="font-medium text-link hover:underline">Back to sign in</Link>}>
      {sent ? (
        <div role="status"><Notice tone="success">If an account exists for {email.trim()}, a reset link is on its way. It expires after a short time.</Notice></div>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          {error && <div role="alert"><Notice tone="danger">{error}</Notice></div>}
          <Field label="Email" required>
            <Input type="email" autoComplete="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email address" placeholder="you@company.com" />
          </Field>
          <Button type="submit" variant="primary" size="md" className="w-full" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'}</Button>
        </form>
      )}
    </AuthShell>
  )
}

/** Opened from the emailed link (via /auth/callback, which signs the recovery session in). Without that session there is nothing to reset. */
export function ResetPasswordPage() {
  const hydrated = useHydrated()
  const [state, setState] = useState<'checking' | 'ready' | 'invalid'>('checking')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (!hydrated || !isSupabaseConfigured()) return
    void getSupabase().auth.getSession().then(({ data }) => setState(data.session ? 'ready' : 'invalid'))
  }, [hydrated])

  if (hydrated && !isSupabaseConfigured()) return <AuthShell title="Choose a new password"><SetupRequired missing={missingSupabaseVars()}>Password reset is not connected yet.</SetupRequired></AuthShell>

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(undefined)
    if (password.length < 8) return setError('Choose a password with at least 8 characters.')
    if (password !== confirm) return setError('The two passwords do not match.')
    setBusy(true)
    const res = await updatePassword(password)
    if (!res.ok) {
      setBusy(false)
      return setError(res.message)
    }
    // end the recovery session so the person signs in with the new password
    await getSupabase().auth.signOut()
    window.location.assign('/login?reason=reset')
  }

  return (
    <AuthShell title="Choose a new password" subtitle={state === 'ready' ? 'Pick something you have not used before.' : undefined} footer={<Link to="/login" className="font-medium text-link hover:underline">Back to sign in</Link>}>
      {state === 'checking' && <p className="text-[13px] text-muted">Checking your link…</p>}
      {state === 'invalid' && (
        <div role="alert">
          <Notice tone="danger">This reset link has expired or was already used. <Link to="/forgot-password" className="font-medium text-link hover:underline">Request a new one</Link>.</Notice>
        </div>
      )}
      {state === 'ready' && (
        <form onSubmit={submit} className="space-y-4" noValidate>
          {error && <div role="alert"><Notice tone="danger">{error}</Notice></div>}
          <Field label="New password" required hint="At least 8 characters.">
            <Input type="password" autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} aria-label="New password" />
          </Field>
          <Field label="Confirm new password" required>
            <Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="Confirm new password" />
          </Field>
          <Button type="submit" variant="primary" size="md" className="w-full" disabled={busy}>{busy ? 'Saving…' : 'Update password'}</Button>
        </form>
      )}
    </AuthShell>
  )
}
