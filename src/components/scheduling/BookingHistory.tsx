import { useMemo, useState } from 'react'
import { format } from 'date-fns'
import { ExternalLink, Video } from 'lucide-react'
import { api, errorMessage } from '#/lib/api'
import { LOCATION_LABEL, type Booking } from '#/scheduling/types'
import { toast } from '#/utils/toast'
import { AppLink } from '#/components/layout/AppLink'
import { Button } from '#/components/ui/Button'
import { Modal } from '#/components/ui/Modal'
import { Badge, EmptyState, Tabs } from '#/components/ui/misc'
import { Textarea } from '#/components/ui/controls'

type Tab = 'upcoming' | 'past' | 'cancelled'

const EMAIL_BADGE: Record<string, { label: string; color: string }> = {
  sent: { label: 'Email sent', color: '#34a853' },
  failed: { label: 'Email failed', color: '#ea4335' },
  setup_required: { label: 'No email (setup required)', color: '#f29900' },
}

export function BookingHistory({ bookings, onChange }: { bookings: Booking[]; onChange: (b: Booking[]) => void }) {
  const [tab, setTab] = useState<Tab>('upcoming')
  const [cancel, setCancel] = useState<Booking | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const now = Date.now()
  const groups = useMemo(() => ({
    upcoming: bookings.filter((b) => b.status === 'confirmed' && new Date(b.end).getTime() >= now).sort((a, b) => a.start.localeCompare(b.start)),
    past: bookings.filter((b) => b.status === 'confirmed' && new Date(b.end).getTime() < now),
    cancelled: bookings.filter((b) => b.status === 'cancelled'),
  }), [bookings, now])
  const list = groups[tab]

  const doCancel = async () => {
    if (!cancel) return
    setBusy(true)
    try {
      const { booking } = await api<{ booking: Booking }>('/api/scheduling', { body: { action: 'cancelBooking', id: cancel.id, reason } })
      onChange(bookings.map((b) => (b.id === booking.id ? booking : b)))
      setCancel(null)
      setReason('')
      toast.success('Booking cancelled', booking.emailStatus === 'sent' ? 'The invitee was emailed.' : undefined)
    } catch (e) {
      toast.error('Not cancelled', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <Tabs className="mb-3" value={tab} onChange={setTab} tabs={[
        { id: 'upcoming', label: 'Upcoming', count: groups.upcoming.length },
        { id: 'past', label: 'Past', count: groups.past.length },
        { id: 'cancelled', label: 'Cancelled', count: groups.cancelled.length },
      ]} />
      {list.length === 0 ? (
        <EmptyState icon="CalendarCheck" title={tab === 'upcoming' ? 'No upcoming bookings' : tab === 'past' ? 'No past bookings' : 'No cancelled bookings'} description={tab === 'upcoming' ? 'Share your booking link and new bookings appear here and on your calendar.' : undefined} />
      ) : (
        <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {list.map((b) => {
            const mail = EMAIL_BADGE[b.emailStatus]
            return (
              <div key={b.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-[13px]">
                <div className="w-40 shrink-0">
                  <div className="font-medium tabular-nums">{format(new Date(b.start), 'EEE, MMM d')}</div>
                  <div className="text-muted tabular-nums">{format(new Date(b.start), 'h:mm a')} – {format(new Date(b.end), 'h:mm a')}</div>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{b.title}</div>
                  <div className="truncate text-muted">{b.inviteeName} · {b.inviteeEmail}{b.company ? ` · ${b.company}` : ''}{b.inviteeTimezone ? ` · ${b.inviteeTimezone}` : ''}</div>
                  {b.status === 'cancelled' && <div className="mt-0.5 text-[12px] text-muted">Cancelled{b.cancelReason ? `: ${b.cancelReason}` : ''}</div>}
                  {b.rescheduledFrom && <div className="mt-0.5 text-[12px] text-muted">Rescheduled from an earlier booking</div>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge>{LOCATION_LABEL[b.location]}</Badge>
                  {mail && <Badge color={mail.color}>{mail.label}</Badge>}
                  {b.joinUrl && b.status === 'confirmed' && <a href={b.joinUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-link hover:underline"><Video size={13} />Join</a>}
                  {b.crmRecordId ? <AppLink to={`/calendar?task=${b.crmRecordId}`} className="inline-flex items-center gap-1 text-link hover:underline"><ExternalLink size={13} />In CRM</AppLink> : <span className="text-[12px] text-muted">Syncing to CRM…</span>}
                  {tab === 'upcoming' && <Button size="sm" onClick={() => setCancel(b)}>Cancel</Button>}
                </div>
              </div>
            )
          })}
        </div>
      )}
      <Modal open={!!cancel} onClose={() => setCancel(null)} title="Cancel this booking?" description={cancel ? `${cancel.title}, ${format(new Date(cancel.start), 'EEE MMM d, h:mm a')}. The invitee is emailed when email is set up.` : ''}
        footer={<><Button onClick={() => setCancel(null)}>Keep it</Button><Button variant="danger" disabled={busy} onClick={() => void doCancel()}>{busy ? 'Cancelling…' : 'Cancel booking'}</Button></>}>
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (shared with the invitee)" maxLength={500} aria-label="Reason" />
      </Modal>
    </div>
  )
}
