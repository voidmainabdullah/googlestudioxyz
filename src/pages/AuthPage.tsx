import { useEffect, useState, type FormEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '#/components/ui/Button'
import { Field, Input } from '#/components/ui/controls'
import { Notice } from '#/components/ui/misc'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { AuthShell, GitHubMark, GoogleMark } from '#/components/auth/AuthShell'
import { StartChooser } from '#/components/layout/StartChooser'
import { isSupabaseConfigured, missingSupabaseVars, resendConfirmation, safeNext, signInWithOAuth, signInWithPassword, signUpWithPassword, type OAuthProvider } from '#/genius/auth/authStore'
import { setPendingStart } from '#/services/onboarding'
import { useHydrated } from '#/hooks/useData'

/** Sign in / sign up: Google, GitHub or email + password. Sign up also asks where to start (blank by default, or a template). */
export function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  const signup = mode === 'signup'
  const hydrated = useHydrated()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState<'form' | OAuthProvider | null>(null)
  const [error, setError] = useState<string>()
  const [info, setInfo] = useState<string>()
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [exists, setExists] = useState(false)
  const [start, setStart] = useState<string | null>(null)
  const [banner, setBanner] = useState<string>()
  const [next, setNext] = useState('/')

  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    if (q.get('reason') === 'expired') setBanner('Your session ended, so we signed you out. Sign in again to continue.')
    else if (q.get('reason') === 'reset') setBanner('Your password was updated. Sign in with the new one.')
    setNext(safeNext(q.get('next')))
  }, [])

  if (hydrated && !isSupabaseConfigured()) {
    return (
      <AuthShell title={signup ? 'Create your account' : 'Sign in'}>
        <SetupRequired missing={missingSupabaseVars()}>Sign-in is not connected yet.</SetupRequired>
      </AuthShell>
    )
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(undefined)
    setInfo(undefined)
    setUnconfirmed(false)
    setExists(false)
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError('Enter a valid email address.')
    if (!password) return setError('Enter your password.')
    if (signup && password.length < 8) return setError('Choose a password with at least 8 characters.')
    setBusy('form')
    if (signup) setPendingStart(start)
    const res = signup ? await signUpWithPassword(email, password, name) : await signInWithPassword(email, password)
    setBusy(null)
    if (!res.ok) {
      setError(res.message)
      setUnconfirmed(res.code === 'unconfirmed')
      setExists(res.code === 'exists')
      return
    }
    if (res.needsConfirmation) return setInfo(`We sent a verification link to ${email.trim()}. Open it to finish creating your account.`)
    // a full reload starts the app cleanly inside this account's own storage namespace
    window.location.assign(next)
  }

  async function oauth(p: OAuthProvider) {
    setError(undefined)
    setBusy(p)
    if (signup) setPendingStart(start)
    const res = await signInWithOAuth(p, next)
    if (!res.ok) {
      setBusy(null)
      setError(res.message)
    }
  }

  async function resend() {
    setBusy('form')
    const res = await resendConfirmation(email)
    setBusy(null)
    if (res.ok) {
      setError(undefined)
      setUnconfirmed(false)
      setInfo(`Verification email sent to ${email.trim()}.`)
    } else setError(res.message)
  }

  const footer = signup ? (
    <>Already have an account? <Link to="/login" className="font-medium text-link hover:underline">Sign in</Link></>
  ) : (
    <>New to Zedue? <Link to="/signup" className="font-medium text-link hover:underline">Create an account</Link></>
  )

  return (
    <AuthShell title={signup ? 'Create your account' : 'Welcome back'} subtitle={signup ? 'Describe the CRM you need and Genius builds it.' : 'Sign in to open your CRM.'} footer={footer} wide={signup}>
      {banner && <div role="status"><Notice>{banner}</Notice></div>}
      <div className="grid gap-2 sm:grid-cols-2">
        <Button size="md" className="w-full" disabled={busy !== null} onClick={() => oauth('google')} aria-label="Continue with Google"><GoogleMark />{busy === 'google' ? 'Redirecting…' : 'Google'}</Button>
        <Button size="md" className="w-full" disabled={busy !== null} onClick={() => oauth('github')} aria-label="Continue with GitHub"><GitHubMark />{busy === 'github' ? 'Redirecting…' : 'GitHub'}</Button>
      </div>
      <div className="flex items-center gap-3 text-xs text-muted-2"><span className="h-px flex-1 bg-line" />or with email<span className="h-px flex-1 bg-line" /></div>
      <form onSubmit={submit} className="space-y-4" noValidate>
        {error && (
          <div role="alert">
            <Notice tone="danger">
              {error}
              {unconfirmed && <button type="button" onClick={resend} className="mt-1 block font-medium text-link hover:underline">Resend the verification email</button>}
              {exists && <Link to="/forgot-password" className="mt-1 block font-medium text-link hover:underline">Reset your password</Link>}
            </Notice>
          </div>
        )}
        {info && <div role="status"><Notice tone="success">{info}</Notice></div>}
        {signup && (
          <Field label="Name">
            <Input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Your name" placeholder="Ada Lovelace" />
          </Field>
        )}
        <Field label="Email" required>
          <Input type="email" autoComplete="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email address" placeholder="you@company.com" />
        </Field>
        <Field label="Password" required hint={signup ? 'At least 8 characters.' : undefined}>
          <Input type="password" autoComplete={signup ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Password" />
        </Field>
        {!signup && <div className="-mt-2 text-right"><Link to="/forgot-password" className="text-[13px] text-link hover:underline">Forgot password?</Link></div>}
        {signup && <StartChooser value={start} onChange={setStart} />}
        <Button type="submit" variant="primary" size="md" className="w-full" disabled={busy !== null}>{busy === 'form' ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}</Button>
      </form>
    </AuthShell>
  )
}
