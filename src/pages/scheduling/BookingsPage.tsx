import { useEffect, useState } from 'react'
import { Copy, ExternalLink } from 'lucide-react'
import { api, errorMessage } from '#/lib/api'
import { useServerData, type SchedulingOverview } from '#/scheduling/client'
import type { BookingProfile } from '#/scheduling/types'
import { copyText } from '#/utils/download'
import { toast } from '#/utils/toast'
import { Page } from '#/components/layout/Page'
import { AppLink } from '#/components/layout/AppLink'
import { Button } from '#/components/ui/Button'
import { Notice, PageHeader, Skeleton, Tabs } from '#/components/ui/misc'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { IntegrationCards } from '#/components/scheduling/IntegrationCards'
import { AvailabilityEditor, defaultProfile } from '#/components/scheduling/AvailabilityEditor'
import { MeetingTypesEditor } from '#/components/scheduling/MeetingTypesEditor'
import { BookingHistory } from '#/components/scheduling/BookingHistory'
import { syncBookingsNow } from '#/planner/bookingSync'

type Tab = 'bookings' | 'types' | 'availability' | 'setup'

/** Calendly-style booking: availability, meeting types, the shareable link and booking history. */
export function BookingsPage() {
  const { data, setData, error, loading, missing, reload } = useServerData<SchedulingOverview>('/api/scheduling')
  const [tab, setTab] = useState<Tab>('bookings')
  const [draft, setDraft] = useState<BookingProfile | null>(null)
  const [saving, setSaving] = useState(false)
  const origin = typeof window !== 'undefined' ? window.location.origin : ''

  useEffect(() => {
    if (data && !draft) {
      setDraft(data.profile ?? defaultProfile(data.email))
      if (!data.profile) setTab('availability')
    }
  }, [data, draft])
  useEffect(() => {
    if (data?.bookings.some((b) => !b.crmSyncedAt)) void syncBookingsNow().then((n) => { if (n) void reload() })
  }, [data, reload])

  const saveProfile = async () => {
    if (!draft || !data) return
    setSaving(true)
    try {
      const { profile } = await api<{ profile: BookingProfile }>('/api/scheduling', { body: { action: 'saveProfile', profile: draft } })
      setData({ ...data, profile })
      setDraft(profile)
      toast.success('Availability saved')
    } catch (e) {
      toast.error('Not saved', errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const live = data?.profile ?? null
  const bookingUrl = live ? `${origin}/book/${live.slug}` : null

  return (
    <Page title="Bookings" wide>
      <PageHeader title="Bookings" icon="CalendarCheck" description="Share a link, let people pick a time that suits you both. Every booking lands on your calendar as a CRM meeting linked to the contact."
        actions={bookingUrl && live?.enabled ? (
          <div className="flex items-center gap-2">
            <Button onClick={async () => { if (await copyText(bookingUrl)) toast.success('Link copied', bookingUrl) }}><Copy size={14} />Copy link</Button>
            <a href={bookingUrl} target="_blank" rel="noreferrer"><Button variant="primary"><ExternalLink size={14} />Open page</Button></a>
          </div>
        ) : undefined} />

      {loading && !data ? (
        <div className="space-y-3"><Skeleton className="h-24" /><Skeleton className="h-64" /></div>
      ) : missing ? (
        <SetupRequired missing={missing} title="Booking needs the server database">Bookings are stored on the server so invitees can book without signing in. Set these on the server, run migration <code className="font-mono text-[12px]">supabase/migrations/0200_scheduling.sql</code>, then reload.</SetupRequired>
      ) : error && !data ? (
        <Notice tone="danger">{error.message} <button type="button" className="font-medium underline" onClick={() => void reload()}>Try again</button></Notice>
      ) : data && draft ? (
        <>
          {live && !live.enabled && <div className="mb-4"><Notice tone="warning">Your booking page is turned off. Nobody can book you until you switch it back on under Availability.</Notice></div>}
          <Tabs className="mb-4" value={tab} onChange={setTab} tabs={[
            { id: 'bookings', label: 'Bookings', count: data.bookings.filter((b) => b.status === 'confirmed' && new Date(b.end) > new Date()).length },
            { id: 'types', label: 'Meeting types', count: data.types.length },
            { id: 'availability', label: 'Availability' },
            { id: 'setup', label: 'Email, reminders & video' },
          ]} />
          {tab === 'bookings' && <BookingHistory bookings={data.bookings} onChange={(bookings) => setData({ ...data, bookings })} />}
          {tab === 'types' && <MeetingTypesEditor types={data.types} onChange={(types) => setData({ ...data, types })} bookingUrl={bookingUrl} status={data.status} live={!!live} />}
          {tab === 'availability' && <AvailabilityEditor value={draft} onChange={setDraft} onSave={() => void saveProfile()} saving={saving} origin={origin} />}
          {tab === 'setup' && (
            <div className="space-y-3">
              <IntegrationCards status={data.status} />
              <p className="text-[13px] text-muted">Connect or disconnect Zoom and Google on the <AppLink to="/meetings" className="text-link hover:underline">Meetings</AppLink> page. With Google connected, busy times on your Google Calendar are blocked on your booking page too.</p>
            </div>
          )}
        </>
      ) : null}
    </Page>
  )
}
