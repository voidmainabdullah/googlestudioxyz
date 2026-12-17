import { useEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { LoadingScreen } from '#/components/brand/LoadingScreen'
import { AuthShell } from '#/components/auth/AuthShell'
import { Notice } from '#/components/ui/misc'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { Button } from '#/components/ui/Button'
import { completeAuthCallback, isSupabaseConfigured, missingSupabaseVars } from '#/genius/auth/authStore'
import { useHydrated } from '#/hooks/useData'

/** Landing page for OAuth, email-verification and password-recovery redirects. Only the logo shows while it completes. */
export function AuthCallbackPage() {
  const hydrated = useHydrated()
  const ran = useRef(false)
  const [failure, setFailure] = useState<{ message: string; cancelled?: boolean }>()

  useEffect(() => {
    if (!hydrated || ran.current || !isSupabaseConfigured()) return
    ran.current = true
    void completeAuthCallback(new URL(window.location.href)).then((r) => {
      // a full navigation boots the app inside the signed-in account (and drops the one-time code from the URL)
      if (r.ok) window.location.replace(r.next)
      else setFailure(r)
    })
  }, [hydrated])

  if (hydrated && !isSupabaseConfigured()) return <AuthShell title="Sign in"><SetupRequired missing={missingSupabaseVars()}>Sign-in is not connected yet.</SetupRequired></AuthShell>
  if (!failure) return <LoadingScreen />
  return (
    <AuthShell title={failure.cancelled ? 'Sign-in cancelled' : 'We could not sign you in'}>
      <div role="alert"><Notice tone={failure.cancelled ? 'info' : 'danger'}>{failure.message}</Notice></div>
      <Link to="/login"><Button variant="primary" size="md" className="w-full">Back to sign in</Button></Link>
    </AuthShell>
  )
}
