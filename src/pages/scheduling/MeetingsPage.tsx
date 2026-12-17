import { useEffect, useMemo, useState } from 'react'
import { Copy, ExternalLink, Plus, Video } from 'lucide-react'
import { api, errorMessage } from '#/lib/api'
import { useServerData, type MeetingsOverview } from '#/scheduling/client'
import type { VideoMeeting, VideoProvider } from '#/scheduling/types'
import { browserTimeZone, formatInZone } from '#/scheduling/tz'
import { usePlanner, updateItem } from '#/planner/usePlanner'
import { toWall } from '#/planner/model'
import { copyText } from '#/utils/download'
import { toast } from '#/utils/toast'
import { Page } from '#/components/layout/Page'
import { Button } from '#/components/ui/Button'
import { Modal } from '#/components/ui/Modal'
import { Field, Input, Select, Textarea } from '#/components/ui/controls'
import { Badge, EmptyState, Notice, PageHeader, Skeleton } from '#/components/ui/misc'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { IntegrationCards } from '#/components/scheduling/IntegrationCards'

interface Draft { provider: VideoProvider; title: string; description: string; start: string; durationMinutes: number; participants: string }

const searchParam = (k: string) => (typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get(k) ?? '')

function nextHour(): string {
  const d = new Date()
  d.setMinutes(0, 0, 0)
  d.setHours(d.getHours() + 1)
  return toWall(d)
}

/** Zoom and Google Meet meetings: connect the accounts, create a link (optionally for a planner task), cancel. */
export function MeetingsPage() {
  const { data, setData, error, loading, missing, reload } = useServerData<MeetingsOverview>('/api/meetings')
  const { items } = usePlanner()
  const [taskId, setTaskId] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const tz = browserTimeZone()
  const task = useMemo(() => items.find((i) => i.id === taskId), [items, taskId])

  useEffect(() => {
    const connected = searchParam('connected')
    const failed = searchParam('connect_error')
    if (connected) toast.success(`${connected === 'zoom' ? 'Zoom' : 'Google'} connected`)
    if (failed) toast.error('Connection failed', failed.replace(/_/g, ' '))
    setTaskId(searchParam('task'))
  }, [])

  const canUse = (p: VideoProvider) => !!data && (p === 'zoom' ? data.status.zoom.connected : data.status.google.connected)

  const openNew = () => {
    const provider: VideoProvider = data && !data.status.zoom.connected && data.status.google.connected ? 'google_meet' : 'zoom'
    setDraft({
      provider,
      title: task?.title ?? '',
      description: task?.description ?? '',
      start: task?.startAt || nextHour(),
      durationMinutes: 30,
      participants: task?.meeting.participants?.map((p) => p.email).join(', ') ?? '',
    })
  }

  useEffect(() => {
    if (task && data && !draft && !task.joinUrl) openNew()
    // open once for the task that sent the person here
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task, data])

  const connect = async (provider: 'zoom' | 'google') => {
    setBusy(provider)
    try {
      const { url } = await api<{ url: string }>('/api/meetings', { body: { action: 'connect', provider, returnTo: '/meetings' } })
      window.location.href = url
    } catch (e) {
      toast.error('Could not connect', errorMessage(e))
      setBusy(null)
    }
  }
  const disconnect = async (provider: 'zoom' | 'google') => {
    setBusy(provider)
    try {
      await api('/api/meetings', { body: { action: 'disconnect', provider } })
      await reload()
    } catch (e) {
      toast.error('Not disconnected', errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  const create = async () => {
    if (!draft || !data) return
    if (!draft.title.trim()) return toast.error('Give the meeting a title')
    setSaving(true)
    try {
      const participants = draft.participants.split(/[\s,;]+/).filter(Boolean).map((email) => ({ email }))
      const { meeting } = await api<{ meeting: VideoMeeting }>('/api/meetings', {
        body: {
          action: 'create',
          meeting: {
            provider: draft.provider, title: draft.title, description: draft.description, start: new Date(draft.start).toISOString(), durationMinutes: draft.durationMinutes, timezone: tz, participants,
            crmLink: task ? { moduleId: task.record.moduleId, recordId: task.id, label: task.title } : {},
          },
        },
      })
      if (task) {
        const end = new Date(new Date(draft.start).getTime() + draft.durationMinutes * 60000)
        updateItem(task.id, {
          kind: task.kind === 'task' ? 'meeting' : task.kind, startAt: draft.start, endAt: toWall(end), allDay: false, joinUrl: meeting.joinUrl,
          meeting: { ...task.meeting, provider: meeting.provider, joinUrl: meeting.joinUrl, passcode: meeting.passcode, meetingId: meeting.providerMeetingId, videoMeetingId: meeting.id, status: 'scheduled', participants: meeting.participants },
        })
      }
      setData({ ...data, meetings: [meeting, ...data.meetings] })
      setDraft(null)
      toast.success('Meeting created', meeting.joinUrl)
    } catch (e) {
      toast.error('Meeting not created', errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const cancel = async (m: VideoMeeting) => {
    if (!data) return
    try {
      const { meeting } = await api<{ meeting: VideoMeeting }>('/api/meetings', { body: { action: 'cancel', id: m.id } })
      setData({ ...data, meetings: data.meetings.map((x) => (x.id === m.id ? meeting : x)) })
      const linked = items.find((i) => i.meeting.videoMeetingId === m.id || (m.crmLink.recordId && i.id === m.crmLink.recordId))
      if (linked) updateItem(linked.id, { meeting: { ...linked.meeting, status: 'cancelled' } })
      toast.success('Meeting cancelled')
    } catch (e) {
      toast.error('Not cancelled', errorMessage(e))
    }
  }

  const upcoming = data?.meetings.filter((m) => m.status === 'scheduled' && new Date(m.start).getTime() + m.durationMinutes * 60000 > Date.now()) ?? []
  const past = data?.meetings.filter((m) => !upcoming.includes(m)) ?? []

  return (
    <Page title="Meetings" wide>
      <PageHeader title="Meetings" icon="CalendarClock" description="Create Zoom and Google Meet links for tasks, events and contacts. Meetings land on the shared calendar."
        actions={data && (data.status.zoom.connected || data.status.google.connected) ? <Button variant="primary" onClick={openNew}><Plus size={14} />New meeting</Button> : undefined} />
      {task && <div className="mb-4"><Notice>Creating a video link for <b>{task.title}</b>. It is saved on the task and shown on the calendar.</Notice></div>}
      {loading && !data ? (
        <div className="space-y-3"><Skeleton className="h-24" /><Skeleton className="h-64" /></div>
      ) : missing ? (
        <SetupRequired missing={missing} title="Meetings need the server database">Run migration <code className="font-mono text-[12px]">supabase/migrations/0200_scheduling.sql</code> and set these on the server, then reload.</SetupRequired>
      ) : error && !data ? (
        <Notice tone="danger">{error.message} <button type="button" className="font-medium underline" onClick={() => void reload()}>Try again</button></Notice>
      ) : data ? (
        <div className="space-y-6">
          <IntegrationCards status={data.status} show={['zoom', 'google']} onConnect={(p) => void connect(p)} onDisconnect={(p) => void disconnect(p)} busy={busy} />
          <section>
            <h2 className="section-label mb-2">Upcoming</h2>
            {upcoming.length ? <MeetingList meetings={upcoming} tz={tz} onCancel={(m) => void cancel(m)} /> : <EmptyState icon="Video" title="No upcoming meetings" description="Connect Zoom or Google, then create a meeting or add one from a task." />}
          </section>
          {past.length > 0 && (
            <section>
              <h2 className="section-label mb-2">Past and cancelled</h2>
              <MeetingList meetings={past.slice(0, 50)} tz={tz} />
            </section>
          )}
        </div>
      ) : null}

      <Modal open={!!draft} onClose={() => setDraft(null)} title="New meeting" footer={
        <div className="flex justify-end gap-2"><Button onClick={() => setDraft(null)}>Cancel</Button><Button variant="primary" disabled={saving || !draft || !canUse(draft.provider)} onClick={() => void create()}>{saving ? 'Creating…' : 'Create meeting'}</Button></div>
      }>
        {draft && (
          <div className="space-y-3">
            <Field label="Video provider">
              <Select value={draft.provider} onChange={(e) => setDraft({ ...draft, provider: e.target.value as VideoProvider })}>
                <option value="zoom">Zoom{canUse('zoom') ? '' : ' (not connected)'}</option>
                <option value="google_meet">Google Meet{canUse('google_meet') ? '' : ' (not connected)'}</option>
              </Select>
            </Field>
            <Field label="Title" required><Input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={`Starts (${tz})`}><Input type="datetime-local" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} /></Field>
              <Field label="Length">
                <Select value={String(draft.durationMinutes)} onChange={(e) => setDraft({ ...draft, durationMinutes: Number(e.target.value) })}>
                  {[15, 30, 45, 60, 90, 120].map((n) => <option key={n} value={n}>{n} minutes</option>)}
                </Select>
              </Field>
            </div>
            <Field label="Participants" hint="Email addresses, separated by commas. They get an invitation."><Input value={draft.participants} onChange={(e) => setDraft({ ...draft, participants: e.target.value })} /></Field>
            <Field label="Description"><Textarea rows={3} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></Field>
          </div>
        )}
      </Modal>
    </Page>
  )
}

function MeetingList({ meetings, tz, onCancel }: { meetings: VideoMeeting[]; tz: string; onCancel?: (m: VideoMeeting) => void }) {
  return (
    <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
      {meetings.map((m) => (
        <li key={m.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
          <Video size={16} className="text-muted" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 truncate font-medium">{m.title}{m.status === 'cancelled' && <Badge>Cancelled</Badge>}{m.bookingId && <Badge>Booking</Badge>}</div>
            <div className="text-[12px] text-muted">{formatInZone(new Date(m.start), tz)} · {m.durationMinutes} min · {m.provider === 'zoom' ? 'Zoom' : 'Google Meet'}{m.passcode ? ` · passcode ${m.passcode}` : ''}{m.crmLink.label ? ` · ${m.crmLink.label}` : ''}</div>
          </div>
          {m.joinUrl && m.status === 'scheduled' && (
            <>
              <Button onClick={async () => { if (await copyText(m.joinUrl)) toast.success('Link copied') }}><Copy size={14} />Copy</Button>
              <a href={m.joinUrl} target="_blank" rel="noreferrer"><Button><ExternalLink size={14} />Join</Button></a>
            </>
          )}
          {onCancel && m.status === 'scheduled' && <Button variant="ghost" onClick={() => onCancel(m)}>Cancel</Button>}
        </li>
      ))}
    </ul>
  )
}
