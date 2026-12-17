import type { SupabaseClient } from '@supabase/supabase-js'
import { ApiError } from '#/server/http'
import { mailer, mailStatus, simpleHtml, type MailMessage } from '#/server/mail/provider'
import { accessToken, googleCalendar, oauthApp } from '#/server/meetings/providers'
import { cancelVideoMeeting, createVideoMeeting, EMAIL_RE, updateVideoMeeting } from '#/server/meetings/service'
import { buildIcs } from '#/scheduling/ics'
import { generateSlots, isSlotOffered, parseAvailability, type Availability, type Interval } from '#/scheduling/slots'
import { formatInZone, isValidTimeZone, wallParts } from '#/scheduling/tz'
import { LOCATION_LABEL, type Booking, type BookingProfile, type LocationKind, type MeetingType, type PublicBookingPage } from '#/scheduling/types'

/* ------------------------------------------------------------------ helpers */

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const SLUG = /^[a-z0-9][a-z0-9-]{2,39}$/
const TYPE_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/
const LOCATIONS: LocationKind[] = ['none', 'zoom', 'google_meet', 'phone', 'in_person', 'custom']

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function newToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const dbFail = (what: string, e?: { message: string } | null): never => {
  console.error(`[booking] ${what}`, e?.message)
  throw new ApiError(500, 'db_error', 'The scheduling database request failed. Did you run supabase/migrations/0200_scheduling.sql?')
}

export function toProfile(r: Record<string, any>): BookingProfile {
  return {
    slug: r.slug, displayName: r.display_name ?? '', timezone: r.timezone, weekly: r.weekly ?? [], overrides: r.overrides ?? [],
    minNoticeMinutes: r.min_notice_minutes, maxWindowDays: r.max_window_days, bufferBefore: r.buffer_before, bufferAfter: r.buffer_after,
    slotInterval: r.slot_interval ?? null, dailyLimit: r.daily_limit ?? null, enabled: r.enabled,
  }
}

export function toType(r: Record<string, any>): MeetingType {
  return {
    id: r.id, slug: r.slug, title: r.title, description: r.description ?? '', durationMinutes: r.duration_minutes, durationOptions: r.duration_options ?? [],
    bufferBefore: r.buffer_before ?? null, bufferAfter: r.buffer_after ?? null, location: r.location, locationDetail: r.location_detail ?? '',
    color: r.color, reminderMinutes: r.reminder_minutes ?? [], active: r.active, position: r.position ?? 0,
  }
}

export function toBooking(r: Record<string, any>): Booking {
  return {
    id: r.id, meetingTypeId: r.meeting_type_id ?? null, title: r.title, start: new Date(r.start_at).toISOString(), end: new Date(r.end_at).toISOString(),
    status: r.status, inviteeName: r.invitee_name, inviteeEmail: r.invitee_email, inviteeTimezone: r.invitee_timezone, inviteePhone: r.invitee_phone ?? '',
    company: r.company ?? '', notes: r.notes ?? '', location: r.location, locationDetail: r.location_detail ?? '', joinUrl: r.join_url ?? '',
    providerMeetingId: r.provider_meeting_id ?? '', passcode: r.passcode ?? '', emailStatus: r.email_status ?? '', rescheduledFrom: r.rescheduled_from ?? null,
    cancelledAt: r.cancelled_at ?? null, cancelReason: r.cancel_reason ?? '', crmSyncedAt: r.crm_synced_at ?? null, crmRecordId: r.crm_record_id ?? null, createdAt: r.created_at,
  }
}

const availabilityOf = (p: BookingProfile, t?: MeetingType | null): Availability => ({
  timezone: p.timezone, weekly: p.weekly, overrides: p.overrides, minNoticeMinutes: p.minNoticeMinutes, maxWindowDays: p.maxWindowDays,
  bufferBefore: t?.bufferBefore ?? p.bufferBefore, bufferAfter: t?.bufferAfter ?? p.bufferAfter, slotInterval: p.slotInterval, dailyLimit: p.dailyLimit,
})

async function hostIdentity(admin: SupabaseClient, userId: string, profile?: BookingProfile | null) {
  const { data } = await admin.auth.admin.getUserById(userId)
  return { email: data.user?.email ?? '', name: profile?.displayName || data.user?.email?.split('@')[0] || 'Host' }
}

/** Busy time of a host: confirmed bookings (with their buffers), CRM calendar blocks and, when connected, Google free/busy. */
export async function hostBusy(admin: SupabaseClient, userId: string, from: Date, to: Date, excludeBookingId?: string, f: typeof fetch = fetch): Promise<{ busy: Interval[]; bookingStarts: string[] }> {
  const [b, blocks] = await Promise.all([
    admin.from('bookings').select('id, start_at, block_start, block_end').eq('user_id', userId).eq('status', 'confirmed').lt('block_start', to.toISOString()).gt('block_end', new Date(from.getTime() - 86400000).toISOString()),
    admin.from('busy_blocks').select('start_at, end_at').eq('user_id', userId).lt('start_at', to.toISOString()).gt('end_at', from.toISOString()),
  ])
  if (b.error) dbFail('busy bookings', b.error)
  const rows = (b.data ?? []).filter((r) => r.id !== excludeBookingId)
  const busy: Interval[] = [
    ...rows.map((r) => ({ start: new Date(r.block_start as string), end: new Date(r.block_end as string) })),
    ...(blocks.data ?? []).map((r) => ({ start: new Date(r.start_at as string), end: new Date(r.end_at as string) })),
  ]
  if (!oauthApp('google').missing.length) {
    try {
      const tok = await accessToken(admin, userId, 'google', f)
      if (tok) busy.push(...(await googleCalendar(f).freeBusy(tok, from, to)))
    } catch (e) {
      console.warn('[booking] google free/busy unavailable', e instanceof Error ? e.message : e)
    }
  }
  return { busy, bookingStarts: rows.map((r) => r.start_at as string) }
}

async function busyWithCounts(admin: SupabaseClient, userId: string, tz: string, from: Date, to: Date, excludeBookingId?: string, f: typeof fetch = fetch) {
  const res = await hostBusy(admin, userId, from, to, excludeBookingId, f)
  const perDay: Record<string, number> = {}
  for (const s of res.bookingStarts) {
    const ymd = wallParts(new Date(s), tz).ymd
    perDay[ymd] = (perDay[ymd] ?? 0) + 1
  }
  return { busy: res.busy, perDay }
}

async function profileBySlug(admin: SupabaseClient, slug: string) {
  if (!SLUG.test(slug)) throw new ApiError(404, 'not_found', 'This booking page does not exist.')
  const { data, error } = await admin.from('booking_profiles').select('*').eq('slug', slug).maybeSingle()
  if (error) dbFail('profile', error)
  if (!data || !data.enabled) throw new ApiError(404, 'not_found', 'This booking page does not exist or is turned off.')
  return { userId: data.user_id as string, profile: toProfile(data) }
}

async function typeBySlug(admin: SupabaseClient, userId: string, slug: string) {
  if (!TYPE_SLUG.test(slug)) throw new ApiError(404, 'not_found', 'This meeting type does not exist.')
  const { data } = await admin.from('meeting_types').select('*').eq('user_id', userId).eq('slug', slug).eq('active', true).maybeSingle()
  if (!data) throw new ApiError(404, 'not_found', 'This meeting type does not exist or is turned off.')
  return toType(data)
}

/* ------------------------------------------------------------------ public */

export async function publicPage(admin: SupabaseClient, slug: string): Promise<PublicBookingPage> {
  const { userId, profile } = await profileBySlug(admin, slug)
  const { data } = await admin.from('meeting_types').select('*').eq('user_id', userId).eq('active', true).order('position')
  return {
    slug: profile.slug, displayName: profile.displayName, timezone: profile.timezone, maxWindowDays: profile.maxWindowDays,
    types: (data ?? []).map(toType).map(({ id, slug: s, title, description, durationMinutes, durationOptions, location, color }) => ({ id, slug: s, title, description, durationMinutes, durationOptions, location, color })),
  }
}

const durationFor = (t: MeetingType, requested: unknown) => {
  const n = Number(requested)
  return n && (n === t.durationMinutes || t.durationOptions.includes(n)) ? n : t.durationMinutes
}

export async function publicSlots(admin: SupabaseClient, slug: string, typeSlug: string, fromIso: string, toIso: string, duration: unknown, now = new Date(), f: typeof fetch = fetch) {
  const { userId, profile } = await profileBySlug(admin, slug)
  const type = await typeBySlug(admin, userId, typeSlug)
  const from = new Date(fromIso)
  const to = new Date(toIso)
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) throw new ApiError(400, 'bad_request', 'Pass from and to as ISO date-times.')
  if (to.getTime() - from.getTime() > 42 * 86400000) throw new ApiError(400, 'bad_request', 'Ask for at most six weeks at a time.')
  const av = availabilityOf(profile, type)
  const { busy, perDay } = await busyWithCounts(admin, userId, profile.timezone, from, to, undefined, f)
  return { slots: generateSlots({ availability: av, durationMinutes: durationFor(type, duration), busy, perDayCount: perDay, now, from, to }), timezone: profile.timezone }
}

export interface BookInput { slug: string; type: string; start: Date; duration: unknown; name: string; email: string; timezone: string; phone: string; company: string; notes: string }

export function parseBookInput(raw: unknown): BookInput {
  const o = (raw ?? {}) as Record<string, unknown>
  const email = str(o.email, 320).toLowerCase()
  if (!EMAIL_RE.test(email)) throw new Error('Enter a valid email address')
  const name = str(o.name, 200)
  if (!name) throw new Error('Enter your name')
  const start = new Date(String(o.start ?? ''))
  if (Number.isNaN(start.getTime())) throw new Error('Pick a time')
  return {
    slug: str(o.slug, 40), type: str(o.type, 40), start, duration: o.duration, name, email,
    timezone: isValidTimeZone(o.timezone) ? (o.timezone as string) : 'UTC', phone: str(o.phone, 40), company: str(o.company, 200), notes: str(o.notes, 2000),
  }
}

interface Origin { origin: string }

function bookingEmails(b: Booking, hostName: string, hostEmail: string, manageUrl: string | null, kind: 'confirmed' | 'rescheduled' | 'cancelled' | 'reminder', sequence = 0): { invitee: MailMessage; host: MailMessage | null } {
  const whenInvitee = `${formatInZone(new Date(b.start), b.inviteeTimezone)} (${b.inviteeTimezone})`
  const where = b.joinUrl || b.locationDetail || LOCATION_LABEL[b.location]
  const rows: [string, string][] = [['What', b.title], ['When', whenInvitee], ...(b.location !== 'none' ? [['Where', where] as [string, string]] : []), ...(b.passcode ? [['Passcode', b.passcode] as [string, string]] : [])]
  const head = { confirmed: 'Your meeting is confirmed', rescheduled: 'Your meeting was rescheduled', cancelled: 'Your meeting was cancelled', reminder: 'Reminder: upcoming meeting' }[kind]
  const cancel = kind === 'cancelled'
  const ics = buildIcs({
    uid: `booking-${b.rescheduledFrom ?? b.id}@genicrm`, start: new Date(b.start), end: new Date(b.end), title: b.title,
    description: [b.notes, b.joinUrl && `Join: ${b.joinUrl}`, manageUrl && `Reschedule or cancel: ${manageUrl}`].filter(Boolean).join('\n'),
    location: b.joinUrl || b.locationDetail || undefined, organizer: hostEmail ? { email: hostEmail, name: hostName } : undefined,
    attendees: [{ email: b.inviteeEmail, name: b.inviteeName }], method: cancel ? 'CANCEL' : 'REQUEST', sequence,
  })
  const links = [...(b.joinUrl && !cancel ? [{ label: 'Join meeting', url: b.joinUrl }] : []), ...(manageUrl && !cancel ? [{ label: 'Reschedule or cancel', url: manageUrl }] : [])]
  const intro = cancel ? `${b.title} with ${hostName} was cancelled.${b.cancelReason ? ` Reason: ${b.cancelReason}` : ''}` : `${b.title} with ${hostName}.`
  const invitee: MailMessage = {
    to: [{ email: b.inviteeEmail, name: b.inviteeName }],
    subject: `${head}: ${b.title}`,
    text: [head, '', intro, '', ...rows.map(([k, v]) => `${k}: ${v}`), ...(manageUrl && !cancel ? ['', `Reschedule or cancel: ${manageUrl}`] : [])].join('\n'),
    html: simpleHtml(head, rows, [intro], links),
    replyTo: hostEmail ? { email: hostEmail, name: hostName } : undefined,
    attachments: kind === 'reminder' ? undefined : [{ filename: cancel ? 'cancel.ics' : 'invite.ics', content: ics, contentType: `text/calendar; method=${cancel ? 'CANCEL' : 'REQUEST'}; charset=utf-8` }],
  }
  const hostRows: [string, string][] = [['Invitee', `${b.inviteeName} <${b.inviteeEmail}>`], ['When', `${formatInZone(new Date(b.start), 'UTC')} UTC (invitee: ${b.inviteeTimezone})`], ...(b.company ? [['Company', b.company] as [string, string]] : []), ...(b.notes ? [['Notes', b.notes] as [string, string]] : []), ...(b.joinUrl ? [['Link', b.joinUrl] as [string, string]] : [])]
  const hostHead = { confirmed: 'New booking', rescheduled: 'Booking rescheduled', cancelled: 'Booking cancelled', reminder: '' }[kind]
  const host: MailMessage | null = hostEmail && kind !== 'reminder'
    ? { to: [{ email: hostEmail, name: hostName }], subject: `${hostHead}: ${b.title} with ${b.inviteeName}`, text: [hostHead, '', ...hostRows.map(([k, v]) => `${k}: ${v}`)].join('\n'), html: simpleHtml(hostHead, hostRows, []), replyTo: { email: b.inviteeEmail, name: b.inviteeName } }
    : null
  return { invitee, host }
}

/** Sends the invitee (and host) emails; returns the status stored on the booking. Never throws. */
async function sendBookingEmails(b: Booking, host: { name: string; email: string }, manageUrl: string | null, kind: 'confirmed' | 'rescheduled' | 'cancelled', sequence = 0): Promise<string> {
  const mail = mailer()
  if (!mail) return 'setup_required'
  const { invitee, host: hostMsg } = bookingEmails(b, host.name, host.email, manageUrl, kind, sequence)
  try {
    await mail.send(invitee)
    if (hostMsg) await mail.send(hostMsg).catch((e) => console.warn('[booking] host email failed', e instanceof Error ? e.message : e))
    return 'sent'
  } catch (e) {
    console.error('[booking] invitee email failed', e instanceof Error ? e.message : e)
    return 'failed'
  }
}

async function scheduleReminders(admin: SupabaseClient, bookingId: string, start: Date, minutes: number[], now = new Date()) {
  const rows = [...new Set(minutes)].filter((m) => m > 0).map((m) => ({ booking_id: bookingId, send_at: new Date(start.getTime() - m * 60000).toISOString() })).filter((r) => new Date(r.send_at) > now)
  if (rows.length) await admin.from('booking_reminders').insert(rows)
}

async function skipReminders(admin: SupabaseClient, bookingId: string) {
  await admin.from('booking_reminders').update({ status: 'skipped' }).eq('booking_id', bookingId).eq('status', 'pending')
}

const isOverlap = (e: { code?: string; message?: string } | null) => !!e && (e.code === '23P01' || /bookings_no_overlap/.test(e.message ?? ''))

async function attachVideo(admin: SupabaseClient, userId: string, host: { name: string; email: string }, type: MeetingType, b: { id: string; title: string; start: Date; duration: number; inviteeEmail: string; inviteeName: string; notes: string }, tz: string, f: typeof fetch) {
  if (type.location !== 'zoom' && type.location !== 'google_meet') return null
  try {
    const vm = await createVideoMeeting(admin, userId, host, {
      provider: type.location, title: b.title, description: b.notes, start: b.start, durationMinutes: b.duration, timezone: tz, recurrence: null,
      participants: [{ email: b.inviteeEmail, name: b.inviteeName }], crmLink: {}, bookingId: b.id,
    }, f, { emailInvites: false })
    return vm
  } catch (e) {
    console.warn('[booking] video meeting not created', e instanceof ApiError ? e.code : e instanceof Error ? e.message : e)
    return null
  }
}

export async function book(admin: SupabaseClient, input: BookInput, o: Origin, now = new Date(), f: typeof fetch = fetch) {
  const { userId, profile } = await profileBySlug(admin, input.slug)
  const type = await typeBySlug(admin, userId, input.type)
  const duration = durationFor(type, input.duration)
  const av = availabilityOf(profile, type)
  const end = new Date(input.start.getTime() + duration * 60000)
  const { busy, perDay } = await busyWithCounts(admin, userId, profile.timezone, new Date(input.start.getTime() - 86400000), new Date(end.getTime() + 86400000), undefined, f)
  if (!isSlotOffered({ availability: av, durationMinutes: duration, busy, perDayCount: perDay, now }, input.start)) throw new ApiError(409, 'slot_taken', 'That time is no longer available. Please pick another one.')
  const token = newToken()
  const title = `${type.title} with ${input.name}`
  const { data, error } = await admin.from('bookings').insert({
    user_id: userId, meeting_type_id: type.id, title, start_at: input.start.toISOString(), end_at: end.toISOString(),
    block_start: new Date(input.start.getTime() - av.bufferBefore * 60000).toISOString(), block_end: new Date(end.getTime() + av.bufferAfter * 60000).toISOString(),
    invitee_name: input.name, invitee_email: input.email, invitee_timezone: input.timezone, invitee_phone: input.phone, company: input.company, notes: input.notes,
    manage_token_hash: await sha256Hex(token), location: type.location, location_detail: type.locationDetail,
  }).select('*').single()
  if (isOverlap(error)) throw new ApiError(409, 'slot_taken', 'Someone just booked that time. Please pick another one.')
  if (error || !data) return dbFail('insert booking', error)
  const host = await hostIdentity(admin, userId, profile)
  const vm = await attachVideo(admin, userId, host, type, { id: data.id, title, start: input.start, duration, inviteeEmail: input.email, inviteeName: input.name, notes: input.notes }, profile.timezone, f)
  let row = data as Record<string, any>
  if (vm) {
    const upd = await admin.from('bookings').update({ join_url: vm.joinUrl, provider_meeting_id: vm.providerMeetingId, passcode: vm.passcode, video_meeting_id: vm.id }).eq('id', data.id).select('*').single()
    if (upd.data) row = upd.data
  }
  await scheduleReminders(admin, data.id, input.start, type.reminderMinutes, now)
  const manageUrl = `${o.origin}/booking/${token}`
  const emailStatus = await sendBookingEmails(toBooking(row), host, manageUrl, 'confirmed')
  await admin.from('bookings').update({ email_status: emailStatus }).eq('id', data.id)
  return { booking: publicView({ ...toBooking(row), emailStatus }, host.name), manageUrl, videoMissing: (type.location === 'zoom' || type.location === 'google_meet') && !vm }
}

/** What an invitee may see about their own booking. */
export function publicView(b: Booking, hostName: string) {
  return {
    title: b.title, start: b.start, end: b.end, status: b.status, inviteeName: b.inviteeName, inviteeEmail: b.inviteeEmail, inviteeTimezone: b.inviteeTimezone,
    location: b.location, locationDetail: b.locationDetail, joinUrl: b.joinUrl, passcode: b.passcode, hostName, emailStatus: b.emailStatus, cancelReason: b.cancelReason,
  }
}

async function bookingByToken(admin: SupabaseClient, token: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw new ApiError(404, 'not_found', 'This link is not valid.')
  const { data } = await admin.from('bookings').select('*').eq('manage_token_hash', await sha256Hex(token)).maybeSingle()
  if (!data) throw new ApiError(404, 'not_found', 'This link is not valid or the booking was replaced by a newer one.')
  return data as Record<string, any>
}

async function profileOf(admin: SupabaseClient, userId: string) {
  const { data } = await admin.from('booking_profiles').select('*').eq('user_id', userId).maybeSingle()
  return data ? toProfile(data) : null
}

export async function manageView(admin: SupabaseClient, token: string) {
  const row = await bookingByToken(admin, token)
  const profile = await profileOf(admin, row.user_id)
  const type = row.meeting_type_id ? (await admin.from('meeting_types').select('*').eq('id', row.meeting_type_id).maybeSingle()).data : null
  const b = toBooking(row)
  return {
    booking: publicView(b, profile?.displayName || 'your host'),
    slug: profile?.enabled ? profile.slug : null,
    type: type ? { slug: type.slug as string, title: type.title as string, durationMinutes: b.end && Math.round((new Date(b.end).getTime() - new Date(b.start).getTime()) / 60000) } : null,
    canChange: b.status === 'confirmed' && new Date(b.start) > new Date(),
  }
}

async function cancelRow(admin: SupabaseClient, row: Record<string, any>, by: 'invitee' | 'host', reason: string, f: typeof fetch, notify = true) {
  const { data, error } = await admin.from('bookings').update({ status: 'cancelled', cancelled_at: new Date().toISOString(), cancel_reason: reason, cancelled_by: by, crm_synced_at: null, updated_at: new Date().toISOString() }).eq('id', row.id).eq('status', 'confirmed').select('*').single()
  if (error || !data) throw new ApiError(409, 'not_active', 'This booking is already cancelled.')
  await skipReminders(admin, row.id)
  const profile = await profileOf(admin, row.user_id)
  const host = await hostIdentity(admin, row.user_id, profile)
  if (row.video_meeting_id) await cancelVideoMeeting(admin, row.user_id, host, row.video_meeting_id, f, { emailInvites: false }).catch(() => undefined)
  if (notify) {
    const st = await sendBookingEmails(toBooking(data), host, null, 'cancelled', 1)
    await admin.from('bookings').update({ email_status: st }).eq('id', row.id)
  }
  return toBooking(data)
}

export async function cancelByToken(admin: SupabaseClient, token: string, reason: string, f: typeof fetch = fetch) {
  const row = await bookingByToken(admin, token)
  if (row.status !== 'confirmed') throw new ApiError(409, 'not_active', 'This booking is already cancelled.')
  const b = await cancelRow(admin, row, 'invitee', reason.slice(0, 500), f)
  return { booking: publicView(b, (await profileOf(admin, row.user_id))?.displayName || 'your host') }
}

export async function rescheduleByToken(admin: SupabaseClient, token: string, start: Date, o: Origin, now = new Date(), f: typeof fetch = fetch) {
  const row = await bookingByToken(admin, token)
  if (row.status !== 'confirmed') throw new ApiError(409, 'not_active', 'This booking was cancelled, so it cannot be rescheduled.')
  if (new Date(row.start_at) <= now) throw new ApiError(409, 'past', 'This meeting already started.')
  const profile = await profileOf(admin, row.user_id)
  if (!profile?.enabled) throw new ApiError(409, 'page_off', 'The host turned off their booking page. Contact them directly.')
  const typeRow = row.meeting_type_id ? (await admin.from('meeting_types').select('*').eq('id', row.meeting_type_id).maybeSingle()).data : null
  const type = typeRow ? toType(typeRow) : null
  const duration = Math.round((new Date(row.end_at).getTime() - new Date(row.start_at).getTime()) / 60000)
  const av = availabilityOf(profile, type)
  const end = new Date(start.getTime() + duration * 60000)
  const { busy, perDay } = await busyWithCounts(admin, row.user_id, profile.timezone, new Date(start.getTime() - 86400000), new Date(end.getTime() + 86400000), row.id, f)
  if (!isSlotOffered({ availability: av, durationMinutes: duration, busy, perDayCount: perDay, now }, start)) throw new ApiError(409, 'slot_taken', 'That time is not available. Please pick another one.')
  // free the old slot first (the new one may overlap it), then claim the new one; put the old one back if that fails
  const old = await admin.from('bookings').update({ status: 'cancelled', cancelled_at: now.toISOString(), cancel_reason: 'Rescheduled', cancelled_by: 'invitee', updated_at: now.toISOString() }).eq('id', row.id).eq('status', 'confirmed').select('id').single()
  if (old.error || !old.data) throw new ApiError(409, 'not_active', 'This booking changed in the meantime. Reload the page.')
  const newTok = newToken()
  const ins = await admin.from('bookings').insert({
    user_id: row.user_id, meeting_type_id: row.meeting_type_id, title: row.title, start_at: start.toISOString(), end_at: end.toISOString(),
    block_start: new Date(start.getTime() - av.bufferBefore * 60000).toISOString(), block_end: new Date(end.getTime() + av.bufferAfter * 60000).toISOString(),
    invitee_name: row.invitee_name, invitee_email: row.invitee_email, invitee_timezone: row.invitee_timezone, invitee_phone: row.invitee_phone, company: row.company, notes: row.notes,
    manage_token_hash: await sha256Hex(newTok), location: row.location, location_detail: row.location_detail, join_url: row.join_url, provider_meeting_id: row.provider_meeting_id,
    passcode: row.passcode, video_meeting_id: row.video_meeting_id, rescheduled_from: row.id, crm_record_id: row.crm_record_id,
  }).select('*').single()
  if (ins.error || !ins.data) {
    await admin.from('bookings').update({ status: 'confirmed', cancelled_at: null, cancel_reason: '', cancelled_by: '' }).eq('id', row.id)
    if (isOverlap(ins.error)) throw new ApiError(409, 'slot_taken', 'Someone just booked that time. Please pick another one.')
    return dbFail('reschedule insert', ins.error)
  }
  // the old row no longer needs a CRM update of its own: the new row carries its CRM record
  await admin.from('bookings').update({ crm_synced_at: now.toISOString() }).eq('id', row.id)
  await skipReminders(admin, row.id)
  await scheduleReminders(admin, ins.data.id, start, type?.reminderMinutes ?? [1440, 60], now)
  const host = await hostIdentity(admin, row.user_id, profile)
  if (row.video_meeting_id) {
    const vm = (await admin.from('video_meetings').select('*').eq('id', row.video_meeting_id).maybeSingle()).data
    if (vm) {
      await updateVideoMeeting(admin, row.user_id, host, vm.id, {
        provider: vm.provider, title: vm.title, description: vm.description, start, durationMinutes: duration, timezone: vm.timezone, recurrence: null,
        participants: vm.participants ?? [], crmLink: vm.crm_link ?? {}, bookingId: ins.data.id,
      }, f, { emailInvites: false }).catch((e) => console.warn('[booking] video reschedule failed', e instanceof Error ? e.message : e))
      await admin.from('video_meetings').update({ booking_id: ins.data.id }).eq('id', vm.id)
    }
  }
  const manageUrl = `${o.origin}/booking/${newTok}`
  const st = await sendBookingEmails(toBooking(ins.data), host, manageUrl, 'rescheduled', 1)
  await admin.from('bookings').update({ email_status: st }).eq('id', ins.data.id)
  return { booking: publicView({ ...toBooking(ins.data), emailStatus: st }, host.name), manageUrl }
}

/* ------------------------------------------------------------------ reminders (cron) */

export async function runReminders(admin: SupabaseClient, now = new Date()) {
  const status = mailStatus()
  const mail = mailer()
  if (!mail) throw new ApiError(503, 'setup_required', `Setup required: set ${status.missing.join(' and ')} on the server.`, { missing: status.missing })
  const { data, error } = await admin.from('booking_reminders').select('id, booking_id, attempts').eq('status', 'pending').lte('send_at', now.toISOString()).order('send_at').limit(50)
  if (error) dbFail('reminders', error)
  let sent = 0, failed = 0, skipped = 0
  for (const r of data ?? []) {
    const claim = await admin.from('booking_reminders').update({ status: 'sending', attempts: (r.attempts ?? 0) + 1 }).eq('id', r.id).eq('status', 'pending').select('id').maybeSingle()
    if (!claim.data) continue
    const b = (await admin.from('bookings').select('*').eq('id', r.booking_id).maybeSingle()).data
    if (!b || b.status !== 'confirmed' || new Date(b.start_at) <= now) {
      await admin.from('booking_reminders').update({ status: 'skipped' }).eq('id', r.id)
      skipped++
      continue
    }
    const profile = await profileOf(admin, b.user_id)
    const host = await hostIdentity(admin, b.user_id, profile)
    const { invitee } = bookingEmails(toBooking(b), host.name, host.email, null, 'reminder')
    try {
      await mail.send(invitee)
      await admin.from('booking_reminders').update({ status: 'sent', sent_at: new Date().toISOString(), last_error: '' }).eq('id', r.id)
      sent++
    } catch (e) {
      const attempts = (r.attempts ?? 0) + 1
      await admin.from('booking_reminders').update({ status: attempts >= 3 ? 'failed' : 'pending', last_error: (e instanceof Error ? e.message : String(e)).slice(0, 300) }).eq('id', r.id)
      failed++
    }
  }
  return { sent, failed, skipped, checked: data?.length ?? 0 }
}

/* ------------------------------------------------------------------ host (signed-in) */

export async function hostOverview(admin: SupabaseClient, userId: string) {
  const [p, t, b] = await Promise.all([
    admin.from('booking_profiles').select('*').eq('user_id', userId).maybeSingle(),
    admin.from('meeting_types').select('*').eq('user_id', userId).order('position'),
    admin.from('bookings').select('*').eq('user_id', userId).gte('start_at', new Date(Date.now() - 365 * 86400000).toISOString()).order('start_at', { ascending: false }).limit(500),
  ])
  if (p.error || t.error || b.error) dbFail('overview', p.error ?? t.error ?? b.error)
  return { profile: p.data ? toProfile(p.data) : null, types: (t.data ?? []).map(toType), bookings: (b.data ?? []).map(toBooking) }
}

export async function saveProfile(admin: SupabaseClient, userId: string, raw: Record<string, unknown>) {
  const slug = str(raw.slug, 40).toLowerCase()
  if (!SLUG.test(slug)) throw new ApiError(400, 'bad_request', 'The link name must be 3–40 lowercase letters, numbers or dashes.')
  const timezone = isValidTimeZone(raw.timezone) ? (raw.timezone as string) : null
  if (!timezone) throw new ApiError(400, 'bad_request', 'Pick a valid time zone.')
  let av
  try {
    av = parseAvailability(raw)
  } catch (e) {
    throw new ApiError(400, 'bad_request', e instanceof Error ? e.message : 'Invalid availability')
  }
  const taken = await admin.from('booking_profiles').select('user_id').eq('slug', slug).maybeSingle()
  if (taken.data && taken.data.user_id !== userId) throw new ApiError(409, 'slug_taken', 'That link name is taken. Try another one.')
  const { data, error } = await admin.from('booking_profiles').upsert({
    user_id: userId, slug, display_name: str(raw.displayName, 120), timezone, weekly: av.weekly, overrides: av.overrides, min_notice_minutes: av.minNoticeMinutes,
    max_window_days: av.maxWindowDays, buffer_before: av.bufferBefore, buffer_after: av.bufferAfter, slot_interval: av.slotInterval, daily_limit: av.dailyLimit,
    enabled: raw.enabled !== false, updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id' }).select('*').single()
  if (error || !data) return dbFail('save profile', error)
  return toProfile(data)
}

export async function saveType(admin: SupabaseClient, userId: string, raw: Record<string, unknown>) {
  const title = str(raw.title, 120)
  if (!title) throw new ApiError(400, 'bad_request', 'Give the meeting type a name.')
  const slug = (str(raw.slug, 40) || title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'meeting'
  if (!TYPE_SLUG.test(slug)) throw new ApiError(400, 'bad_request', 'The link name may only contain lowercase letters, numbers and dashes.')
  const duration = Math.floor(Number(raw.durationMinutes))
  if (!(duration >= 5 && duration <= 720)) throw new ApiError(400, 'bad_request', 'Duration must be 5–720 minutes.')
  const location = LOCATIONS.includes(raw.location as LocationKind) ? (raw.location as LocationKind) : 'none'
  const ints = (v: unknown, lo: number, hi: number) => [...new Set((Array.isArray(v) ? v : []).map((x) => Math.floor(Number(x))).filter((n) => n >= lo && n <= hi))].slice(0, 6)
  const buf = (v: unknown) => (v === null || v === undefined || v === '' ? null : Math.min(240, Math.max(0, Math.floor(Number(v)) || 0)))
  const row = {
    user_id: userId, slug, title, description: str(raw.description, 2000), duration_minutes: duration, duration_options: ints(raw.durationOptions, 5, 720).filter((n) => n !== duration),
    buffer_before: buf(raw.bufferBefore), buffer_after: buf(raw.bufferAfter), location, location_detail: str(raw.locationDetail, 500),
    color: /^#[0-9a-f]{6}$/i.test(String(raw.color)) ? String(raw.color) : '#3ea1ff', reminder_minutes: ints(raw.reminderMinutes, 5, 10080),
    active: raw.active !== false, position: Math.floor(Number(raw.position) || 0), updated_at: new Date().toISOString(),
  }
  const id = str(raw.id, 40)
  const res = id
    ? await admin.from('meeting_types').update(row).eq('id', id).eq('user_id', userId).select('*').single()
    : await admin.from('meeting_types').insert(row).select('*').single()
  if (res.error?.code === '23505') throw new ApiError(409, 'slug_taken', 'You already have a meeting type with that link name.')
  if (res.error || !res.data) return dbFail('save type', res.error)
  return toType(res.data)
}

export async function deleteType(admin: SupabaseClient, userId: string, id: string) {
  // bookings keep their history (meeting_type_id becomes null); the type just stops being bookable
  const { error } = await admin.from('meeting_types').delete().eq('id', id).eq('user_id', userId)
  if (error) dbFail('delete type', error)
}

export async function hostCancel(admin: SupabaseClient, userId: string, id: string, reason: string, f: typeof fetch = fetch) {
  const { data } = await admin.from('bookings').select('*').eq('id', id).eq('user_id', userId).maybeSingle()
  if (!data) throw new ApiError(404, 'not_found', 'That booking was not found.')
  return cancelRow(admin, data, 'host', reason.slice(0, 500), f)
}

export async function syncBusy(admin: SupabaseClient, userId: string, raw: unknown) {
  const list = (Array.isArray(raw) ? raw : []).slice(0, 1000).flatMap((x) => {
    const o = (x ?? {}) as Record<string, unknown>
    const s = new Date(String(o.start ?? ''))
    const e = new Date(String(o.end ?? ''))
    const id = str(o.id, 120)
    return id && !Number.isNaN(s.getTime()) && e > s ? [{ user_id: userId, source: 'crm', external_id: id, title: str(o.title, 200) || 'Busy', start_at: s.toISOString(), end_at: e.toISOString(), updated_at: new Date().toISOString() }] : []
  })
  const del = await admin.from('busy_blocks').delete().eq('user_id', userId).eq('source', 'crm')
  if (del.error) dbFail('clear busy', del.error)
  if (list.length) {
    const ins = await admin.from('busy_blocks').insert(list)
    if (ins.error) dbFail('busy', ins.error)
  }
  return { count: list.length }
}

export async function markSynced(admin: SupabaseClient, userId: string, raw: unknown) {
  const items = (Array.isArray(raw) ? raw : []).slice(0, 200)
  for (const x of items) {
    const o = (x ?? {}) as Record<string, unknown>
    const id = str(o.id, 40)
    if (!id) continue
    await admin.from('bookings').update({ crm_synced_at: new Date().toISOString(), crm_record_id: str(o.recordId, 80) || null }).eq('id', id).eq('user_id', userId)
  }
  return { count: items.length }
}

export async function unsynced(admin: SupabaseClient, userId: string) {
  const { data, error } = await admin.from('bookings').select('*').eq('user_id', userId).is('crm_synced_at', null).order('created_at').limit(100)
  if (error) dbFail('unsynced', error)
  return (data ?? []).map(toBooking)
}
