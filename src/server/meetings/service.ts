import type { SupabaseClient } from '@supabase/supabase-js'
import { ApiError } from '#/server/http'
import { mailer, simpleHtml } from '#/server/mail/provider'
import { buildIcs } from '#/scheduling/ics'
import { describeRecurrence, parseRecurrence, toRRule } from '#/scheduling/recurrence'
import { formatInZone, isValidTimeZone } from '#/scheduling/tz'
import type { Participant, VideoMeeting, VideoMeetingHistory, VideoProvider } from '#/scheduling/types'
import { accessToken, googleCalendar, oauthApp, providerOf, videoApi, type MeetingInput } from './providers'

export const EMAIL_RE = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]{2,}$/

export interface MeetingRequest {
  provider: VideoProvider
  title: string
  description: string
  start: Date
  durationMinutes: number
  timezone: string
  recurrence: ReturnType<typeof parseRecurrence>
  participants: Participant[]
  crmLink: { moduleId?: string; recordId?: string; label?: string }
  bookingId?: string | null
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

export function parseMeetingRequest(raw: unknown): MeetingRequest {
  const o = (raw ?? {}) as Record<string, unknown>
  if (o.provider !== 'zoom' && o.provider !== 'google_meet') throw new Error('provider must be zoom or google_meet')
  const title = str(o.title, 200)
  if (!title) throw new Error('A title is required')
  const start = new Date(String(o.start ?? ''))
  if (Number.isNaN(start.getTime())) throw new Error('start must be an ISO date-time')
  const durationMinutes = Math.floor(Number(o.durationMinutes))
  if (!(durationMinutes >= 5 && durationMinutes <= 1440)) throw new Error('Duration must be 5–1440 minutes')
  const timezone = isValidTimeZone(o.timezone) ? (o.timezone as string) : 'UTC'
  const participants = (Array.isArray(o.participants) ? o.participants : []).slice(0, 100).flatMap((p) => {
    const x = (p ?? {}) as Record<string, unknown>
    const email = str(x.email, 320).toLowerCase()
    return EMAIL_RE.test(email) ? [{ email, ...(str(x.name, 200) ? { name: str(x.name, 200) } : {}) }] : []
  })
  const link = (o.crmLink ?? {}) as Record<string, unknown>
  return {
    provider: o.provider, title, description: str(o.description, 4000), start, durationMinutes, timezone,
    recurrence: parseRecurrence(o.recurrence), participants,
    crmLink: { moduleId: str(link.moduleId, 80) || undefined, recordId: str(link.recordId, 80) || undefined, label: str(link.label, 200) || undefined },
  }
}

export function toVideoMeeting(r: Record<string, any>): VideoMeeting {
  return {
    id: r.id, provider: r.provider, status: r.status, title: r.title, description: r.description ?? '', start: new Date(r.start_at).toISOString(),
    durationMinutes: r.duration_minutes, timezone: r.timezone, recurrence: r.recurrence ?? null, participants: r.participants ?? [],
    joinUrl: r.join_url ?? '', providerMeetingId: r.provider_meeting_id ?? '', passcode: r.passcode ?? '', calendarEventId: r.calendar_event_id ?? '',
    bookingId: r.booking_id ?? null, crmLink: r.crm_link ?? {}, invitationStatus: r.invitation_status ?? '', createdAt: r.created_at, updatedAt: r.updated_at,
  }
}

const input = (m: MeetingRequest): MeetingInput => ({ title: m.title, description: m.description, start: m.start, durationMinutes: m.durationMinutes, timezone: m.timezone, recurrence: m.recurrence, participants: m.participants })

/** The provider token, or a clear error: setup required (server lacks the app keys) or not connected (user has not authorised). */
async function tokenFor(admin: SupabaseClient, userId: string, provider: VideoProvider, f: typeof fetch): Promise<string> {
  const p = providerOf(provider)
  const app = oauthApp(p)
  if (app.missing.length) throw new ApiError(503, 'setup_required', `Setup required: set ${app.missing.join(' and ')} on the server.`, { missing: app.missing })
  const tok = await accessToken(admin, userId, p, f)
  if (!tok) throw new ApiError(409, 'not_connected', `Connect ${provider === 'zoom' ? 'Zoom' : 'Google'} first (Meetings → Connections).`, { provider: p })
  return tok
}

async function optionalGoogle(admin: SupabaseClient, userId: string, f: typeof fetch): Promise<string | null> {
  if (oauthApp('google').missing.length) return null
  try {
    return await accessToken(admin, userId, 'google', f)
  } catch {
    return null
  }
}

async function history(admin: SupabaseClient, meetingId: string, userId: string, action: string, detail: Record<string, unknown> = {}) {
  await admin.from('video_meeting_history').insert({ meeting_id: meetingId, user_id: userId, action, detail })
}

interface Host { email?: string; name?: string }

/** Email invitations with an .ics file; returns the invitation status that is stored on the meeting. */
async function emailInvites(m: MeetingRequest & { joinUrl: string; passcode: string; uid: string; sequence: number }, host: Host, method: 'REQUEST' | 'CANCEL'): Promise<string> {
  if (!m.participants.length) return 'no_participants'
  const mail = mailer()
  if (!mail) return 'setup_required'
  const end = new Date(m.start.getTime() + m.durationMinutes * 60000)
  const when = `${formatInZone(m.start, m.timezone)} (${m.timezone})`
  const ics = buildIcs({
    uid: m.uid, start: m.start, end, title: m.title, description: [m.description, m.joinUrl && `Join: ${m.joinUrl}`, m.passcode && `Passcode: ${m.passcode}`].filter(Boolean).join('\n'),
    location: m.joinUrl, url: m.joinUrl || undefined, organizer: host.email ? { email: host.email, name: host.name } : undefined, attendees: m.participants, method, sequence: m.sequence,
    rrule: m.recurrence ? toRRule(m.recurrence) : undefined,
  })
  const cancel = method === 'CANCEL'
  const rows: [string, string][] = [['When', when], ...(m.recurrence ? [['Repeats', describeRecurrence(m.recurrence)] as [string, string]] : []), ...(m.joinUrl && !cancel ? [['Join', m.joinUrl] as [string, string]] : []), ...(m.passcode && !cancel ? [['Passcode', m.passcode] as [string, string]] : [])]
  const subject = cancel ? `Cancelled: ${m.title}` : m.sequence > 0 ? `Updated invitation: ${m.title}` : `Invitation: ${m.title}`
  try {
    await mail.send({
      to: m.participants,
      subject,
      text: [subject, '', ...rows.map(([k, v]) => `${k}: ${v}`), '', m.description].join('\n'),
      html: simpleHtml(subject, rows, m.description ? [m.description] : [], m.joinUrl && !cancel ? [{ label: 'Join meeting', url: m.joinUrl }] : []),
      replyTo: host.email ? { email: host.email, name: host.name } : undefined,
      attachments: [{ filename: cancel ? 'cancel.ics' : 'invite.ics', content: ics, contentType: `text/calendar; method=${method}; charset=utf-8` }],
    })
    return 'email_sent'
  } catch (e) {
    console.error('[meetings] invitation email failed', e instanceof Error ? e.message : e)
    return 'email_failed'
  }
}

export async function createVideoMeeting(admin: SupabaseClient, userId: string, host: Host, m: MeetingRequest, f: typeof fetch = fetch, opts: { emailInvites?: boolean } = {}): Promise<VideoMeeting> {
  const token = await tokenFor(admin, userId, m.provider, f)
  const pm = await videoApi(m.provider, f).create(token, input(m))
  let calendarEventId = pm.calendarEventId
  let invitationStatus = m.provider === 'google_meet' ? (m.participants.length ? 'google_calendar' : 'no_participants') : ''
  if (m.provider === 'zoom') {
    const g = await optionalGoogle(admin, userId, f)
    if (g) {
      try {
        calendarEventId = await googleCalendar(f).create(g, { ...input(m), location: pm.joinUrl, description: [m.description, `Join Zoom: ${pm.joinUrl}`, pm.passcode && `Passcode: ${pm.passcode}`].filter(Boolean).join('\n') })
        invitationStatus = m.participants.length ? 'google_calendar' : 'no_participants'
      } catch {
        calendarEventId = ''
      }
    }
    if (!calendarEventId) invitationStatus = opts.emailInvites === false ? 'booking_email' : await emailInvites({ ...m, joinUrl: pm.joinUrl, passcode: pm.passcode, uid: `zoom-${pm.providerMeetingId}@genicrm`, sequence: 0 }, host, 'REQUEST')
  }
  const { data, error } = await admin.from('video_meetings').insert({
    user_id: userId, provider: m.provider, title: m.title, description: m.description, start_at: m.start.toISOString(), duration_minutes: m.durationMinutes,
    timezone: m.timezone, recurrence: m.recurrence, participants: m.participants, join_url: pm.joinUrl, host_url: pm.hostUrl, provider_meeting_id: pm.providerMeetingId,
    passcode: pm.passcode, calendar_event_id: calendarEventId, booking_id: m.bookingId ?? null, crm_link: m.crmLink, invitation_status: invitationStatus,
  }).select('*').single()
  if (error || !data) {
    // the provider meeting exists: remove it again rather than leave an orphan nobody can see
    await videoApi(m.provider, f).cancel(token, m.provider === 'zoom' ? pm.providerMeetingId : pm.calendarEventId).catch(() => undefined)
    console.error('[meetings] insert', error?.message)
    throw new ApiError(500, 'db_error', 'The meeting could not be saved. Did you run migration 0200_scheduling.sql?')
  }
  await history(admin, data.id, userId, 'created', { provider: m.provider, start: m.start.toISOString(), invitationStatus })
  return toVideoMeeting(data)
}

async function ownMeeting(admin: SupabaseClient, userId: string, id: string) {
  const { data } = await admin.from('video_meetings').select('*').eq('id', id).eq('user_id', userId).maybeSingle()
  if (!data) throw new ApiError(404, 'not_found', 'That meeting was not found.')
  return data as Record<string, any>
}

export async function updateVideoMeeting(admin: SupabaseClient, userId: string, host: Host, id: string, m: MeetingRequest, f: typeof fetch = fetch, opts: { emailInvites?: boolean } = {}): Promise<VideoMeeting> {
  const row = await ownMeeting(admin, userId, id)
  if (row.status === 'cancelled') throw new ApiError(409, 'cancelled', 'A cancelled meeting cannot be edited. Create a new one.')
  if (row.provider !== m.provider) throw new ApiError(400, 'bad_request', 'The provider of an existing meeting cannot change. Cancel it and create a new one.')
  const token = await tokenFor(admin, userId, m.provider, f)
  const api = videoApi(m.provider, f)
  await api.update(token, m.provider === 'zoom' ? row.provider_meeting_id : row.calendar_event_id, input(m))
  const sequence = (row.sequence ?? 0) + 1
  let invitationStatus = row.invitation_status as string
  if (m.provider === 'zoom') {
    const g = row.calendar_event_id ? await optionalGoogle(admin, userId, f) : null
    if (g) await googleCalendar(f).update(g, row.calendar_event_id, { ...input(m), location: row.join_url }).catch(() => undefined)
    else if (opts.emailInvites !== false) invitationStatus = await emailInvites({ ...m, joinUrl: row.join_url, passcode: row.passcode, uid: `zoom-${row.provider_meeting_id}@genicrm`, sequence }, host, 'REQUEST')
  }
  const rescheduled = new Date(row.start_at).getTime() !== m.start.getTime() || row.duration_minutes !== m.durationMinutes
  const { data, error } = await admin.from('video_meetings').update({
    title: m.title, description: m.description, start_at: m.start.toISOString(), duration_minutes: m.durationMinutes, timezone: m.timezone, recurrence: m.recurrence,
    participants: m.participants, crm_link: m.crmLink, invitation_status: invitationStatus, sequence, updated_at: new Date().toISOString(),
  }).eq('id', id).select('*').single()
  if (error || !data) throw new ApiError(500, 'db_error', 'The meeting was updated at the provider but could not be saved here. Reload and try again.')
  await history(admin, id, userId, rescheduled ? 'rescheduled' : 'updated', { from: row.start_at, to: m.start.toISOString(), durationMinutes: m.durationMinutes })
  return toVideoMeeting(data)
}

export async function cancelVideoMeeting(admin: SupabaseClient, userId: string, host: Host, id: string, f: typeof fetch = fetch, opts: { emailInvites?: boolean } = {}): Promise<VideoMeeting> {
  const row = await ownMeeting(admin, userId, id)
  if (row.status === 'cancelled') return toVideoMeeting(row)
  const provider = row.provider as VideoProvider
  const token = await tokenFor(admin, userId, provider, f)
  await videoApi(provider, f).cancel(token, provider === 'zoom' ? row.provider_meeting_id : row.calendar_event_id)
  if (provider === 'zoom') {
    const g = row.calendar_event_id ? await optionalGoogle(admin, userId, f) : null
    if (g) await googleCalendar(f).cancel(g, row.calendar_event_id).catch(() => undefined)
    else if (opts.emailInvites !== false) await emailInvites({ ...(rowToRequest(row)), joinUrl: row.join_url, passcode: '', uid: `zoom-${row.provider_meeting_id}@genicrm`, sequence: (row.sequence ?? 0) + 1 }, host, 'CANCEL')
  }
  const { data } = await admin.from('video_meetings').update({ status: 'cancelled', sequence: (row.sequence ?? 0) + 1, updated_at: new Date().toISOString() }).eq('id', id).select('*').single()
  await history(admin, id, userId, 'cancelled')
  return toVideoMeeting(data ?? { ...row, status: 'cancelled' })
}

function rowToRequest(row: Record<string, any>): MeetingRequest {
  return {
    provider: row.provider, title: row.title, description: row.description ?? '', start: new Date(row.start_at), durationMinutes: row.duration_minutes,
    timezone: row.timezone, recurrence: row.recurrence ?? null, participants: row.participants ?? [], crmLink: row.crm_link ?? {}, bookingId: row.booking_id,
  }
}

export async function listVideoMeetings(admin: SupabaseClient, userId: string): Promise<{ meetings: VideoMeeting[]; history: VideoMeetingHistory[] }> {
  const { data, error } = await admin.from('video_meetings').select('*').eq('user_id', userId).order('start_at', { ascending: false }).limit(300)
  if (error) throw new ApiError(500, 'db_error', 'Could not load meetings. Did you run migration 0200_scheduling.sql?')
  const { data: h } = await admin.from('video_meeting_history').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(500)
  return {
    meetings: (data ?? []).map(toVideoMeeting),
    history: (h ?? []).map((x: Record<string, any>) => ({ id: x.id, meetingId: x.meeting_id, action: x.action, detail: x.detail ?? {}, createdAt: x.created_at })),
  }
}
