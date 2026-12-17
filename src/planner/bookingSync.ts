import { api } from '#/lib/api'
import { useRecordStore } from '#/stores/recordStore'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import type { Booking } from '#/scheduling/types'
import { LOCATION_LABEL } from '#/scheduling/types'
import { toItem, toWall, toYmd, type ItemPatch, type MeetingInfo } from './model'
import { createItem, ensurePlannerModule, updateItem } from './usePlanner'

/** The planner item a booking becomes: a meeting on the shared calendar, linked back by `meeting.bookingId`. */
export function bookingPatch(b: Booking): ItemPatch {
  const start = new Date(b.start)
  const end = new Date(b.end)
  const cancelled = b.status === 'cancelled'
  const provider: MeetingInfo['provider'] = b.location === 'zoom' || b.location === 'google_meet' ? b.location : ''
  const lines = [
    `Booked by ${b.inviteeName} <${b.inviteeEmail}>${b.company ? ` (${b.company})` : ''}`,
    b.inviteePhone ? `Phone: ${b.inviteePhone}` : '',
    b.location !== 'none' ? `Location: ${LOCATION_LABEL[b.location]}${b.locationDetail ? ` - ${b.locationDetail}` : ''}` : '',
    b.notes ? `\n${b.notes}` : '',
    cancelled ? `\nCancelled${b.cancelReason ? `: ${b.cancelReason}` : ''}` : '',
  ].filter(Boolean)
  return {
    kind: 'meeting',
    title: cancelled ? `Cancelled: ${b.title}` : b.title,
    startAt: toWall(start),
    endAt: toWall(end),
    allDay: false,
    due: toYmd(start),
    description: lines.join('\n'),
    joinUrl: b.joinUrl,
    tags: ['booking'],
    meeting: {
      provider,
      joinUrl: b.joinUrl,
      passcode: b.passcode,
      meetingId: b.providerMeetingId,
      bookingId: b.id,
      status: cancelled ? 'cancelled' : 'scheduled',
      participants: [{ email: b.inviteeEmail, name: b.inviteeName }],
    },
  }
}

/** Creates or updates the planner item of each booking; returns the record id per booking id. */
export function applyBookings(moduleId: string, bookings: Booking[]): { id: string; recordId: string }[] {
  const records = useRecordStore.getState().records.filter((r) => r.moduleId === moduleId && !r.archived)
  const byBooking = new Map<string, string>()
  for (const r of records) {
    const bid = toItem(r).meeting.bookingId
    if (bid) byBooking.set(bid, r.id)
  }
  const out: { id: string; recordId: string }[] = []
  for (const b of bookings) {
    // a cancelled booking that never reached the planner has nothing to show
    const existing = byBooking.get(b.id) ?? (b.crmRecordId && records.some((r) => r.id === b.crmRecordId) ? b.crmRecordId : undefined)
    if (!existing && b.status === 'cancelled') {
      out.push({ id: b.id, recordId: '' })
      continue
    }
    const patch = bookingPatch(b)
    if (existing) {
      updateItem(existing, patch)
      out.push({ id: b.id, recordId: existing })
    } else {
      const res = createItem(moduleId, { ...patch, status: 'to_do', priority: 'medium' })
      if (res.record) out.push({ id: b.id, recordId: res.record.id })
    }
  }
  return out
}

let running: Promise<number> | null = null

/** Copies confirmed (and newly cancelled or rescheduled) bookings into the planner, then marks them synced. Returns how many. */
export function syncBookingsNow(): Promise<number> {
  if (running) return running
  running = (async () => {
    const ws = useWorkspaceStore.getState().currentId
    if (!ws) return 0
    const { bookings } = await api<{ bookings: Booking[] }>('/api/scheduling?unsynced=1')
    if (!bookings.length) return 0
    const module = ensurePlannerModule(ws)
    const items = applyBookings(module.id, bookings)
    if (items.length) await api('/api/scheduling', { body: { action: 'markSynced', items } })
    return items.length
  })()
    .catch(() => 0)
    .finally(() => {
      running = null
    })
  return running
}
