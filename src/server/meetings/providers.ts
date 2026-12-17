import type { SupabaseClient } from '@supabase/supabase-js'
import { readServerEnv, type ServerEnv } from '#/genius/server/env'
import { ApiError } from '#/server/http'
import { toRRule, toZoomRecurrence, type Recurrence } from '#/scheduling/recurrence'
import type { Participant, ProviderStatus, VideoProvider } from '#/scheduling/types'

/** OAuth apps the server needs. Read per request. */
export type OAuthProvider = 'zoom' | 'google'
const clean = (v: string | undefined) => (v ?? '').trim()

export const PROVIDER_ENV: Record<OAuthProvider, [string, string]> = {
  zoom: ['ZOOM_CLIENT_ID', 'ZOOM_CLIENT_SECRET'],
  google: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
}

export function oauthApp(p: OAuthProvider, env: ServerEnv = readServerEnv()) {
  const [idVar, secretVar] = PROVIDER_ENV[p]
  const clientId = clean(env[idVar])
  const clientSecret = clean(env[secretVar])
  return { clientId, clientSecret, missing: [...(clientId ? [] : [idVar]), ...(clientSecret ? [] : [secretVar])] }
}

export const providerOf = (v: VideoProvider): OAuthProvider => (v === 'zoom' ? 'zoom' : 'google')

const GOOGLE_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.freebusy']

export function authorizeUrl(p: OAuthProvider, clientId: string, redirectUri: string, state: string): string {
  if (p === 'zoom') {
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, state })
    return `https://zoom.us/oauth/authorize?${q}`
  }
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: GOOGLE_SCOPES.join(' '), access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state })
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`
}

interface TokenResponse { access_token: string; refresh_token?: string; expires_in?: number; scope?: string }

async function tokenRequest(p: OAuthProvider, body: Record<string, string>, f: typeof fetch, env?: ServerEnv): Promise<TokenResponse> {
  const app = oauthApp(p, env)
  if (app.missing.length) throw new ApiError(503, 'setup_required', `Setup required: set ${app.missing.join(' and ')} on the server.`, { missing: app.missing })
  const res =
    p === 'zoom'
      ? await f('https://zoom.us/oauth/token', { method: 'POST', headers: { authorization: `Basic ${btoa(`${app.clientId}:${app.clientSecret}`)}`, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })
      : await f('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...body, client_id: app.clientId, client_secret: app.clientSecret }) })
  const j = (await res.json().catch(() => ({}))) as TokenResponse & { error?: string; error_description?: string; reason?: string }
  if (!res.ok || !j.access_token) {
    console.error(`[meetings] ${p} token request failed`, res.status, j.error ?? j.reason ?? '')
    throw new ApiError(502, 'provider_auth_failed', `${p === 'zoom' ? 'Zoom' : 'Google'} did not accept the authorization. Reconnect and try again.`)
  }
  return j
}

export async function exchangeCode(p: OAuthProvider, code: string, redirectUri: string, f: typeof fetch = fetch, env?: ServerEnv) {
  const tok = await tokenRequest(p, { grant_type: 'authorization_code', code, redirect_uri: redirectUri }, f, env)
  let accountEmail = ''
  let accountId = ''
  try {
    if (p === 'zoom') {
      const me = (await (await f('https://api.zoom.us/v2/users/me', { headers: { authorization: `Bearer ${tok.access_token}` } })).json()) as { email?: string; id?: string }
      accountEmail = me.email ?? ''
      accountId = me.id ?? ''
    } else {
      const me = (await (await f('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${tok.access_token}` } })).json()) as { email?: string; sub?: string }
      accountEmail = me.email ?? ''
      accountId = me.sub ?? ''
    }
  } catch {
    /* the account label is cosmetic */
  }
  return { ...tok, accountEmail, accountId }
}

export async function saveToken(admin: SupabaseClient, userId: string, p: OAuthProvider, t: TokenResponse & { accountEmail?: string; accountId?: string }, workspaceId = '') {
  const row: Record<string, unknown> = {
    user_id: userId, provider: p, workspace_id: workspaceId, access_token: t.access_token, scope: t.scope ?? '',
    expires_at: t.expires_in ? new Date(Date.now() + t.expires_in * 1000).toISOString() : null, updated_at: new Date().toISOString(),
  }
  if (t.refresh_token) row.refresh_token = t.refresh_token
  if (t.accountEmail !== undefined) row.account_email = t.accountEmail
  if (t.accountId !== undefined) row.account_id = t.accountId
  const { error } = await admin.from('meeting_oauth_tokens').upsert(row, { onConflict: 'user_id,provider' })
  if (error) {
    console.error('[meetings] save token', error.message)
    throw new ApiError(500, 'db_error', 'Could not save the connection. Did you run migration 0200_scheduling.sql?')
  }
}

export async function deleteToken(admin: SupabaseClient, userId: string, p: OAuthProvider) {
  await admin.from('meeting_oauth_tokens').delete().eq('user_id', userId).eq('provider', p)
}

/** A valid access token for the user, refreshed when it is about to expire; null when the user has not connected. */
export async function accessToken(admin: SupabaseClient, userId: string, p: OAuthProvider, f: typeof fetch = fetch, env?: ServerEnv): Promise<string | null> {
  const { data } = await admin.from('meeting_oauth_tokens').select('access_token, refresh_token, expires_at').eq('user_id', userId).eq('provider', p).maybeSingle()
  if (!data) return null
  const exp = data.expires_at ? new Date(data.expires_at as string).getTime() : Infinity
  if (exp - Date.now() > 60_000) return data.access_token as string
  if (!data.refresh_token) return null
  const tok = await tokenRequest(p, { grant_type: 'refresh_token', refresh_token: data.refresh_token as string }, f, env)
  await saveToken(admin, userId, p, tok)
  return tok.access_token
}

export async function providerStatus(admin: SupabaseClient | null, userId: string | null, env: ServerEnv = readServerEnv()): Promise<{ zoom: ProviderStatus; google: ProviderStatus }> {
  const rows = admin && userId ? ((await admin.from('meeting_oauth_tokens').select('provider, account_email').eq('user_id', userId)).data ?? []) : []
  const one = (p: OAuthProvider): ProviderStatus => {
    const app = oauthApp(p, env)
    const row = rows.find((r) => r.provider === p)
    return { configured: app.missing.length === 0, connected: !!row, accountEmail: (row?.account_email as string) ?? '', missing: app.missing }
  }
  return { zoom: one('zoom'), google: one('google') }
}

/* ------------------------------------------------------------------ video providers */

export interface MeetingInput {
  title: string
  description: string
  start: Date
  durationMinutes: number
  timezone: string
  recurrence: Recurrence | null
  participants: Participant[]
}
export interface ProviderMeeting { providerMeetingId: string; joinUrl: string; hostUrl: string; passcode: string; calendarEventId: string }

export interface VideoApi {
  create(token: string, m: MeetingInput): Promise<ProviderMeeting>
  update(token: string, providerMeetingId: string, m: MeetingInput): Promise<Partial<ProviderMeeting>>
  cancel(token: string, providerMeetingId: string): Promise<void>
}

async function call(f: typeof fetch, url: string, token: string, method: string, body?: unknown): Promise<Record<string, any>> {
  const res = await f(url, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  if (res.status === 204 || (method === 'DELETE' && (res.status === 404 || res.status === 410))) return {}
  const j = (await res.json().catch(() => ({}))) as Record<string, any>
  if (!res.ok) {
    const msg = String(j.message ?? j.error?.message ?? res.statusText ?? '').slice(0, 200)
    console.error('[meetings] provider call failed', method, url.split('?')[0], res.status, msg)
    throw new ApiError(502, 'provider_error', `The meeting provider refused the request (${res.status})${msg ? `: ${msg}` : ''}.`)
  }
  return j
}

const zoomTime = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z')

export function zoomApi(f: typeof fetch = fetch): VideoApi {
  const body = (m: MeetingInput) => ({
    topic: m.title.slice(0, 200),
    agenda: m.description.slice(0, 2000),
    type: m.recurrence ? 8 : 2,
    start_time: zoomTime(m.start),
    duration: m.durationMinutes,
    timezone: m.timezone,
    ...(m.recurrence ? { recurrence: toZoomRecurrence(m.recurrence, m.start) } : {}),
    settings: { join_before_host: false, waiting_room: true, meeting_invitees: m.participants.map((p) => ({ email: p.email })) },
  })
  return {
    async create(token, m) {
      const j = await call(f, 'https://api.zoom.us/v2/users/me/meetings', token, 'POST', body(m))
      if (!j.join_url || !j.id) throw new ApiError(502, 'provider_error', 'Zoom did not return a meeting link.')
      return { providerMeetingId: String(j.id), joinUrl: String(j.join_url), hostUrl: String(j.start_url ?? ''), passcode: String(j.password ?? ''), calendarEventId: '' }
    },
    async update(token, id, m) {
      await call(f, `https://api.zoom.us/v2/meetings/${encodeURIComponent(id)}`, token, 'PATCH', body(m))
      return {}
    },
    async cancel(token, id) {
      await call(f, `https://api.zoom.us/v2/meetings/${encodeURIComponent(id)}?schedule_for_reminder=true`, token, 'DELETE')
    },
  }
}

const GCAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'

/** A Google Calendar event body; `meet` asks Google to attach a new Meet conference. */
export function googleEventBody(m: MeetingInput & { location?: string }, meet: boolean, requestId?: string) {
  const end = new Date(m.start.getTime() + m.durationMinutes * 60000)
  return {
    summary: m.title,
    description: m.description,
    ...(m.location ? { location: m.location } : {}),
    start: { dateTime: m.start.toISOString(), timeZone: m.timezone },
    end: { dateTime: end.toISOString(), timeZone: m.timezone },
    attendees: m.participants.map((p) => ({ email: p.email, ...(p.name ? { displayName: p.name } : {}) })),
    ...(m.recurrence ? { recurrence: [toRRule(m.recurrence)] } : {}),
    ...(meet ? { conferenceData: { createRequest: { requestId: requestId ?? crypto.randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } } : {}),
  }
}

export function googleMeetApi(f: typeof fetch = fetch): VideoApi {
  return {
    async create(token, m) {
      const j = await call(f, `${GCAL}?conferenceDataVersion=1&sendUpdates=all`, token, 'POST', googleEventBody(m, true))
      const video = (j.conferenceData?.entryPoints as { entryPointType: string; uri: string; pin?: string }[] | undefined)?.find((e) => e.entryPointType === 'video')
      const joinUrl = String(j.hangoutLink ?? video?.uri ?? '')
      if (!joinUrl) throw new ApiError(502, 'provider_error', 'Google did not attach a Meet link. Check that Google Meet is enabled for this Google account.')
      return { providerMeetingId: String(j.conferenceData?.conferenceId ?? ''), joinUrl, hostUrl: String(j.htmlLink ?? ''), passcode: String(video?.pin ?? ''), calendarEventId: String(j.id) }
    },
    async update(token, eventId, m) {
      await call(f, `${GCAL}/${encodeURIComponent(eventId)}?conferenceDataVersion=1&sendUpdates=all`, token, 'PATCH', googleEventBody(m, false))
      return {}
    },
    async cancel(token, eventId) {
      await call(f, `${GCAL}/${encodeURIComponent(eventId)}?sendUpdates=all`, token, 'DELETE')
    },
  }
}

/** A plain calendar event (with the Zoom link as its location) so attendees get Google's invitation. */
export const googleCalendar = (f: typeof fetch = fetch) => ({
  create: async (token: string, m: MeetingInput & { location?: string }) => String((await call(f, `${GCAL}?sendUpdates=all`, token, 'POST', googleEventBody(m, false))).id ?? ''),
  update: async (token: string, id: string, m: MeetingInput & { location?: string }) => void (await call(f, `${GCAL}/${encodeURIComponent(id)}?sendUpdates=all`, token, 'PATCH', googleEventBody(m, false))),
  cancel: async (token: string, id: string) => void (await call(f, `${GCAL}/${encodeURIComponent(id)}?sendUpdates=all`, token, 'DELETE')),
  /** busy intervals on the primary calendar */
  freeBusy: async (token: string, from: Date, to: Date) => {
    const j = await call(f, 'https://www.googleapis.com/calendar/v3/freeBusy', token, 'POST', { timeMin: from.toISOString(), timeMax: to.toISOString(), items: [{ id: 'primary' }] })
    const busy = (j.calendars?.primary?.busy ?? []) as { start: string; end: string }[]
    return busy.map((b) => ({ start: new Date(b.start), end: new Date(b.end) }))
  },
})

export const videoApi = (p: VideoProvider, f: typeof fetch = fetch): VideoApi => (p === 'zoom' ? zoomApi(f) : googleMeetApi(f))
