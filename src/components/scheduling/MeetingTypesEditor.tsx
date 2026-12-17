import { useState } from 'react'
import { Clock, Copy, ExternalLink, Pencil, Plus, Trash2 } from 'lucide-react'
import { api, errorMessage } from '#/lib/api'
import { LOCATION_LABEL, type IntegrationStatus, type LocationKind, type MeetingType } from '#/scheduling/types'
import { copyText } from '#/utils/download'
import { confirmDialog, toast } from '#/utils/toast'
import { Button } from '#/components/ui/Button'
import { Modal } from '#/components/ui/Modal'
import { Badge, EmptyState } from '#/components/ui/misc'
import { Checkbox, Field, Input, NumberInput, Select, Switch, Textarea } from '#/components/ui/controls'

const REMINDERS = [{ m: 15, label: '15 min' }, { m: 60, label: '1 hour' }, { m: 240, label: '4 hours' }, { m: 1440, label: '1 day' }, { m: 2880, label: '2 days' }]
const COLORS = ['#3ea1ff', '#7b68ee', '#00a3bf', '#34a853', '#f29900', '#ea4335', '#e8710a', '#9aa0a6']
const DURATIONS = [15, 30, 45, 60, 90, 120]

const blank = (position: number): MeetingType => ({
  id: '', slug: '', title: '', description: '', durationMinutes: 30, durationOptions: [], bufferBefore: null, bufferAfter: null,
  location: 'none', locationDetail: '', color: COLORS[0]!, reminderMinutes: [1440, 60], active: true, position,
})

export function MeetingTypesEditor({ types, onChange, bookingUrl, status, live }: { types: MeetingType[]; onChange: (t: MeetingType[]) => void; bookingUrl: string | null; status: IntegrationStatus; live: boolean }) {
  const [edit, setEdit] = useState<MeetingType | null>(null)
  const [saving, setSaving] = useState(false)

  const save = async () => {
    if (!edit) return
    setSaving(true)
    try {
      const { type } = await api<{ type: MeetingType }>('/api/scheduling', { body: { action: 'saveType', type: edit } })
      onChange(edit.id ? types.map((t) => (t.id === type.id ? type : t)) : [...types, type])
      setEdit(null)
      toast.success('Meeting type saved')
    } catch (e) {
      toast.error('Not saved', errorMessage(e))
    } finally {
      setSaving(false)
    }
  }
  const remove = async (t: MeetingType) => {
    if (!(await confirmDialog({ title: `Delete “${t.title}”?`, message: 'Its link stops working. Existing bookings stay in your history.', confirmLabel: 'Delete', danger: true }))) return
    try {
      await api('/api/scheduling', { body: { action: 'deleteType', id: t.id } })
      onChange(types.filter((x) => x.id !== t.id))
    } catch (e) {
      toast.error('Not deleted', errorMessage(e))
    }
  }
  const locationWarning = (l: LocationKind) =>
    l === 'zoom' && !status.zoom.connected ? 'Zoom is not connected, so bookings of this type get no Zoom link until you connect it on the Meetings page.'
      : l === 'google_meet' && !status.google.connected ? 'Google is not connected, so bookings of this type get no Meet link until you connect it on the Meetings page.'
        : ''

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-[13px] text-muted">{live ? 'Each type has its own link. Invitees pick one, then a time.' : 'Save your availability first to get a booking link.'}</p>
        <Button variant="primary" onClick={() => setEdit(blank(types.length))}><Plus size={14} />New meeting type</Button>
      </div>
      {types.length === 0 ? (
        <EmptyState icon="CalendarClock" title="No meeting types yet" description="Create one, for example a 30-minute intro call, and share its link." />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {types.map((t) => {
            const url = bookingUrl ? `${bookingUrl}?type=${t.slug}` : ''
            return (
              <div key={t.id} className="flex flex-col rounded-xl border border-line border-t-4 bg-surface p-4" style={{ borderTopColor: t.color }}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">{t.title}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted">
                      <span className="inline-flex items-center gap-1"><Clock size={12} />{[t.durationMinutes, ...t.durationOptions].sort((a, b) => a - b).join(' / ')} min</span>
                      <span>{LOCATION_LABEL[t.location]}</span>
                    </div>
                  </div>
                  {!t.active && <Badge>Off</Badge>}
                </div>
                {t.description && <p className="mt-2 line-clamp-2 text-[13px] text-muted">{t.description}</p>}
                {locationWarning(t.location) && <p className="mt-2 text-[12px] text-warning">{locationWarning(t.location)}</p>}
                <div className="mt-auto flex items-center gap-1 pt-3">
                  <Button size="sm" disabled={!url} onClick={async () => { if (await copyText(url)) toast.success('Link copied', url) }}><Copy size={13} />Copy link</Button>
                  {url && <a href={url} target="_blank" rel="noreferrer" className="grid size-8 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-fg" aria-label="Open booking page"><ExternalLink size={14} /></a>}
                  <span className="flex-1" />
                  <button type="button" aria-label="Edit" onClick={() => setEdit(t)} className="grid size-8 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-fg"><Pencil size={14} /></button>
                  <button type="button" aria-label="Delete" onClick={() => void remove(t)} className="grid size-8 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-danger"><Trash2 size={14} /></button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Edit meeting type' : 'New meeting type'} size="lg"
        footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" disabled={saving || !edit?.title.trim()} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</Button></>}>
        {edit && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" required><Input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} placeholder="Intro call" maxLength={120} autoFocus /></Field>
            <Field label="Link name" hint="Empty to derive it from the name."><Input value={edit.slug} onChange={(e) => setEdit({ ...edit, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} placeholder="intro-call" maxLength={40} /></Field>
            <Field label="Description" className="sm:col-span-2"><Textarea value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} maxLength={2000} placeholder="What the meeting is about, what to prepare." /></Field>
            <Field label="Duration"><NumberInput value={edit.durationMinutes} onChange={(v) => setEdit({ ...edit, durationMinutes: v === '' ? 30 : v })} min={5} max={720} step={5} suffix="min" /></Field>
            <Field label="Other lengths invitees can choose">
              <div className="flex flex-wrap gap-x-3 gap-y-1.5 pt-1">
                {DURATIONS.filter((d) => d !== edit.durationMinutes).map((d) => (
                  <Checkbox key={d} checked={edit.durationOptions.includes(d)} onChange={(on) => setEdit({ ...edit, durationOptions: on ? [...edit.durationOptions, d] : edit.durationOptions.filter((x) => x !== d) })} label={`${d}m`} />
                ))}
              </div>
            </Field>
            <Field label="Location">
              <Select value={edit.location} onChange={(e) => setEdit({ ...edit, location: e.target.value as LocationKind })} items={(Object.keys(LOCATION_LABEL) as LocationKind[]).map((k) => ({ value: k, label: LOCATION_LABEL[k] }))} />
            </Field>
            <Field label={edit.location === 'phone' ? 'Phone number' : edit.location === 'in_person' ? 'Address' : edit.location === 'custom' ? 'Meeting link' : 'Location details'} hint={edit.location === 'zoom' || edit.location === 'google_meet' ? 'A fresh link is created for every booking.' : undefined}>
              <Input value={edit.locationDetail} onChange={(e) => setEdit({ ...edit, locationDetail: e.target.value })} disabled={edit.location === 'none' || edit.location === 'zoom' || edit.location === 'google_meet'} maxLength={500} />
            </Field>
            {locationWarning(edit.location) && <p className="text-[12px] text-warning sm:col-span-2">{locationWarning(edit.location)}</p>}
            <Field label="Buffer before" hint="Empty to use your availability default."><NumberInput value={edit.bufferBefore ?? ''} onChange={(v) => setEdit({ ...edit, bufferBefore: v === '' ? null : v })} min={0} max={240} step={5} suffix="min" /></Field>
            <Field label="Buffer after" hint="Empty to use your availability default."><NumberInput value={edit.bufferAfter ?? ''} onChange={(v) => setEdit({ ...edit, bufferAfter: v === '' ? null : v })} min={0} max={240} step={5} suffix="min" /></Field>
            <Field label="Email reminders before the meeting" className="sm:col-span-2" hint={status.email.configured ? undefined : 'Saved now; sent once email and the reminder cron are set up.'}>
              <div className="flex flex-wrap gap-x-4 gap-y-1.5 pt-1">
                {REMINDERS.map((r) => <Checkbox key={r.m} checked={edit.reminderMinutes.includes(r.m)} onChange={(on) => setEdit({ ...edit, reminderMinutes: on ? [...edit.reminderMinutes, r.m] : edit.reminderMinutes.filter((x) => x !== r.m) })} label={r.label} />)}
              </div>
            </Field>
            <Field label="Colour">
              <div className="flex gap-1.5 pt-1">
                {COLORS.map((c) => <button key={c} type="button" aria-label={c} aria-pressed={edit.color === c} onClick={() => setEdit({ ...edit, color: c })} className="size-6 rounded-full ring-offset-2 ring-offset-surface aria-pressed:ring-2 aria-pressed:ring-fg" style={{ background: c }} />)}
              </div>
            </Field>
            <div className="flex items-end pb-1.5"><Switch checked={edit.active} onChange={(v) => setEdit({ ...edit, active: v })} label="Bookable" /></div>
          </div>
        )}
      </Modal>
    </div>
  )
}
