import { create } from 'zustand'
import { createClient, type SupabaseClient, type UserIdentity } from '@supabase/supabase-js'
import { adoptLegacyData, LOCAL_NAMESPACE, setStorageNamespace } from '#/services/storage/storageService'
import { setTenantId } from '../tenant'
import { getSupabaseConfig } from '../supabaseConfig'

/**
 * Supabase auth: email + password, Google and GitHub (Supabase OAuth). Only the public URL + anon key are used here; there is no
 * service-role key anywhere in client code. The Supabase user id is the tenant id: it namespaces browser storage
 * (`crm:u:<id>:*`), scopes summaries and caches, and is re-derived by the server from the verified access token.
 *
 * When Supabase is not configured the app still renders: status is 'unconfigured' and auth screens show a "Setup required" state.
 */
export type AuthStatus = 'loading' | 'signedOut' | 'signedIn' | 'unconfigured'
export type OAuthProvider = 'google' | 'github'

interface AuthState {
  status: AuthStatus
  userId?: string
  email?: string
  emailConfirmed?: boolean
  /** set when the session ended on its own (expired / revoked elsewhere) rather than by the user pressing "Sign out" */
  sessionExpired?: boolean
  /** resolve the persisted session once, on the client */
  init: () => Promise<void>
}

let client: SupabaseClient | null = null

export const isSupabaseConfigured = () => getSupabaseConfig().configured
export const missingSupabaseVars = () => getSupabaseConfig().missing

export function getSupabase(): SupabaseClient {
  if (typeof window === 'undefined') throw new Error('Supabase auth is client-only')
  const cfg = getSupabaseConfig()
  if (!cfg.configured) throw new Error(`Setup required: set ${cfg.missing.join(' and ')}`)
  // PKCE: OAuth, email-confirmation and recovery links return a one-time `code` that this browser exchanges (see /auth/callback)
  client ??= createClient(cfg.url, cfg.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, flowType: 'pkce' } })
  return client
}

/**
 * Point every storage read/write and the tenant scope at this user. Must run before `initApp`. A signed-in account starts from
 * its own namespace only: un-namespaced legacy data is never auto-assigned to it (it is offered for quarantine and an explicit
 * claim instead); only the account-less local mode opens a copy of it.
 */
export function applyTenant(userId: string) {
  setStorageNamespace(userId)
  try {
    window.localStorage.setItem('crm:ns', userId)
  } catch {
    /* storage unavailable: the app already warns about that */
  }
  if (userId === LOCAL_NAMESPACE) adoptLegacyData(userId)
  setTenantId(userId)
}

let started: Promise<void> | null = null
let userInitiatedSignOut = false

export const useAuthStore = create<AuthState>((set, get) => ({
  status: 'loading',
  init: () =>
    (started ??= (async () => {
      if (!isSupabaseConfigured()) {
        // no accounts yet: the app still opens in a local-only namespace so nothing crashes; every server feature says "Setup required"
        applyTenant(LOCAL_NAMESPACE)
        set({ status: 'unconfigured' })
        return
      }
      try {
        const sb = getSupabase()
        const { data } = await sb.auth.getSession()
        const u = data.session?.user
        if (u) {
          applyTenant(u.id)
          set({ status: 'signedIn', userId: u.id, email: u.email ?? undefined, emailConfirmed: !!u.email_confirmed_at })
        } else set({ status: 'signedOut' })

        // keep the app in step with the session: refreshed users, password recovery, and a session that ends by itself
        sb.auth.onAuthStateChange((event, session) => {
          const prev = get()
          if (event === 'SIGNED_OUT') {
            if (prev.status === 'signedIn' && !userInitiatedSignOut) {
              set({ status: 'signedOut', sessionExpired: true })
              window.location.assign('/login?reason=expired')
            } else set({ status: 'signedOut' })
          } else if ((event === 'USER_UPDATED' || event === 'TOKEN_REFRESHED') && session?.user) {
            set({ email: session.user.email ?? undefined, emailConfirmed: !!session.user.email_confirmed_at })
          }
        })
      } catch {
        set({ status: 'signedOut' })
      }
    })()),
}))

/** Access token for server calls (refreshed automatically by supabase-js when it is about to expire). */
export async function getAccessToken(): Promise<string | undefined> {
  if (!isSupabaseConfigured()) return undefined
  try {
    const { data } = await getSupabase().auth.getSession()
    return data.session?.access_token
  } catch {
    return undefined
  }
}

export type AuthOutcome = { ok: true; needsConfirmation?: boolean } | { ok: false; message: string; code?: 'exists' | 'unconfirmed' | 'cancelled' }

/** Plain-language messages for the errors Supabase returns. */
export function friendlyAuthError(m: string): string {
  if (/invalid login/i.test(m)) return 'That email and password do not match.'
  if (/email not confirmed/i.test(m)) return 'Please confirm your email first. Check your inbox for the verification link.'
  if (/already registered|already been registered|already exists/i.test(m)) return 'An account with that email already exists. Try signing in, or reset your password.'
  if (/same password|different from the old/i.test(m)) return 'Choose a password that is different from your current one.'
  if (/password/i.test(m) && /(short|least|weak|characters)/i.test(m)) return 'Choose a longer password (at least 8 characters).'
  if (/rate limit|too many|security purposes/i.test(m)) return 'Too many attempts. Please wait a minute and try again.'
  if (/email/i.test(m) && /(invalid|valid)/i.test(m)) return 'Enter a valid email address.'
  if (/provider is not enabled|unsupported provider/i.test(m)) return 'That sign-in method is not enabled yet. The owner needs to switch it on in Supabase.'
  if (/identity.*already|already.*linked/i.test(m)) return 'That account is already linked to another user.'
  if (/fetch|network|failed to fetch/i.test(m)) return 'Could not reach the sign-in service. Check your connection.'
  if (/expired|invalid.*(token|code|link)|otp/i.test(m)) return 'That link has expired or was already used. Request a new one.'
  return m || 'Something went wrong. Please try again.'
}

const origin = () => window.location.origin
/** Only same-site relative paths are ever used as a post-login destination (no open redirects). */
export const safeNext = (n: string | null | undefined, fallback = '/'): string => (n && /^\/(?!\/)[\w\-./?=&%]*$/.test(n) ? n : fallback)

export async function signInWithPassword(email: string, password: string): Promise<AuthOutcome> {
  try {
    const { error } = await getSupabase().auth.signInWithPassword({ email: email.trim(), password })
    if (!error) return { ok: true }
    return { ok: false, message: friendlyAuthError(error.message), code: /not confirmed/i.test(error.message) ? 'unconfirmed' : undefined }
  } catch (e) {
    return { ok: false, message: friendlyAuthError(e instanceof Error ? e.message : '') }
  }
}

export async function signUpWithPassword(email: string, password: string, fullName?: string): Promise<AuthOutcome> {
  try {
    const { data, error } = await getSupabase().auth.signUp({
      email: email.trim(),
      password,
      options: { emailRedirectTo: `${origin()}/auth/callback?next=/`, data: fullName?.trim() ? { full_name: fullName.trim() } : undefined },
    })
    if (error) return { ok: false, message: friendlyAuthError(error.message), code: /already/i.test(error.message) ? 'exists' : undefined }
    // with email confirmation on, Supabase answers a duplicate sign-up with a user that has no identities (it must not reveal who exists)
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) return { ok: false, message: 'An account with that email already exists. Try signing in, or reset your password.', code: 'exists' }
    return { ok: true, needsConfirmation: !data.session }
  } catch (e) {
    return { ok: false, message: friendlyAuthError(e instanceof Error ? e.message : '') }
  }
}

export async function resendConfirmation(email: string): Promise<AuthOutcome> {
  try {
    const { error } = await getSupabase().auth.resend({ type: 'signup', email: email.trim(), options: { emailRedirectTo: `${origin()}/auth/callback?next=/` } })
    return error ? { ok: false, message: friendlyAuthError(error.message) } : { ok: true }
  } catch (e) {
    return { ok: false, message: friendlyAuthError(e instanceof Error ? e.message : '') }
  }
}

export async function signInWithOAuth(provider: OAuthProvider, next = '/'): Promise<AuthOutcome> {
  try {
    const { error } = await getSupabase().auth.signInWithOAuth({ provider, options: { redirectTo: `${origin()}/auth/callback?next=${encodeURIComponent(safeNext(next))}` } })
    return error ? { ok: false, message: friendlyAuthError(error.message) } : { ok: true }
  } catch (e) {
    return { ok: false, message: friendlyAuthError(e instanceof Error ? e.message : '') }
  }
}

export async function requestPasswordReset(email: string): Promise<AuthOutcome> {
  try {
    const { error } = await getSupabase().auth.resetPasswordForEmail(email.trim(), { redirectTo: `${origin()}/auth/callback?next=${encodeURIComponent('/reset-password')}` })
    return error ? { ok: false, message: friendlyAuthError(error.message) } : { ok: true }
  } catch (e) {
    return { ok: false, message: friendlyAuthError(e instanceof Error ? e.message : '') }
  }
}

/** Used by the reset page (recovery session) and by Settings (signed-in user). */
export async function updatePassword(password: string): Promise<AuthOutcome> {
  try {
    const { error } = await getSupabase().auth.updateUser({ password })
    return error ? { ok: false, message: friendlyAuthError(error.message) } : { ok: true }
  } catch (e) {
    return { ok: false, message: friendlyAuthError(e instanceof Error ? e.message : '') }
  }
}

export type CallbackOutcome = { ok: true; next: string } | { ok: false; message: string; cancelled?: boolean }

/** Completes an OAuth / email-confirmation / recovery redirect: reports provider errors, otherwise exchanges the one-time code. */
export async function completeAuthCallback(url: URL): Promise<CallbackOutcome> {
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''))
  const err = url.searchParams.get('error') ?? hash.get('error')
  const code = url.searchParams.get('error_code') ?? hash.get('error_code')
  const desc = url.searchParams.get('error_description') ?? hash.get('error_description')
  const next = safeNext(url.searchParams.get('next'))
  if (err || code) {
    if (err === 'access_denied' && !/expired|invalid/i.test(desc ?? '')) return { ok: false, cancelled: true, message: 'Sign-in was cancelled. You can try again whenever you like.' }
    if (code === 'otp_expired' || /expired/i.test(desc ?? '')) return { ok: false, message: 'That link has expired or was already used. Request a new one.' }
    return { ok: false, message: friendlyAuthError(desc ?? 'The sign-in could not be completed.') }
  }
  const authCode = url.searchParams.get('code')
  if (!authCode) {
    // already signed in (e.g. the page was reloaded after the exchange)
    const { data } = await getSupabase().auth.getSession()
    return data.session ? { ok: true, next } : { ok: false, message: 'This sign-in link is missing its code. Please start again.' }
  }
  const { error } = await getSupabase().auth.exchangeCodeForSession(authCode)
  if (error) {
    const { data } = await getSupabase().auth.getSession()
    if (data.session) return { ok: true, next } // a second tab/refresh already completed it
    return { ok: false, message: friendlyAuthError(error.message) }
  }
  return { ok: true, next }
}

export async function listIdentities(): Promise<UserIdentity[]> {
  const { data } = await getSupabase().auth.getUserIdentities()
  return data?.identities ?? []
}

/** Account linking (needs "manual linking" enabled in Supabase): attaches Google/GitHub to the signed-in account. */
export async function linkProvider(provider: OAuthProvider): Promise<AuthOutcome> {
  try {
    const { error } = await getSupabase().auth.linkIdentity({ provider, options: { redirectTo: `${origin()}/auth/callback?next=${encodeURIComponent('/settings')}` } })
    return error ? { ok: false, message: friendlyAuthError(error.message) } : { ok: true }
  } catch (e) {
    return { ok: false, message: friendlyAuthError(e instanceof Error ? e.message : '') }
  }
}

export async function unlinkProvider(identity: UserIdentity): Promise<AuthOutcome> {
  try {
    const { error } = await getSupabase().auth.unlinkIdentity(identity)
    return error ? { ok: false, message: friendlyAuthError(error.message) } : { ok: true }
  } catch (e) {
    return { ok: false, message: friendlyAuthError(e instanceof Error ? e.message : '') }
  }
}

export async function signOut(): Promise<void> {
  userInitiatedSignOut = true
  try {
    if (isSupabaseConfigured()) await getSupabase().auth.signOut()
  } finally {
    try {
      window.localStorage.removeItem('crm:ns')
    } catch {
      /* ignore */
    }
    // stores are initialised once per page load: a full reload guarantees no data of this account survives in memory
    window.location.assign('/login')
  }
}
