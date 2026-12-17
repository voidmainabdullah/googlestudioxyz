import { useEffect, useState } from 'react'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Field, Input, Select, Textarea } from '#/components/ui/controls'
import { DateTimePicker } from '#/components/ui/DatePicker'
import { Segmented } from '#/components/ui/misc'
import { toast } from '#/utils/toast'
import type { EngagementKind, Ref } from '../types'
import { ENGAGEMENT_META, logEngagement, updateEngagement, useEngagementStore } from '../engagements/store'
import { syncLinks } from '../relations/store'
import { useRefsOf } from './hooks'
import { LinksField } from './LinksField'
import { fromLocalInput, toLocalInput } from './time'

const OUTCOMES: Partial<Record<EngagementKind, string[]>> = {
  call: ['Connected', 'No answer', 'Left voicemail', 'Busy', 'Wrong number'],
  meeting: ['Scheduled', 'Completed', 'Rescheduled', 'No show', 'Cancelled'],
  email: ['Sent', 'Replied', 'Bounced'],
  whatsapp: ['Sent', 'Delivered', 'Read', 'Replied'],
  sms: ['Sent', 'Delivered', 'Replied'],
  linkedin: ['Sent', 'Accepted', 'Replied'],
  postal: ['Sent', 'Delivered', 'Returned'],
}

/** Log (or schedule) a note, email, call, meeting, WhatsApp, SMS, LinkedIn message or letter, linked to records. */
export function EngagementDialog({ kind: initialKind, links: initialLinks, scheduled, engagementId, onClose }: { kind: EngagementKind; links: Ref[]; scheduled?: boolean; engagementId?: string; onClose: () => void }) {
  const existing = useEngagementStore((s) => s.items.find((e) => e.id === engagementId))
  const existingLinks = useRefsOf(engagementId ? { kind: 'engagement', id: engagementId } : null, 'record')
  const [kind, setKind] = useState<EngagementKind>(existing?.kind ?? initialKind)
  const [subject, setSubject] = useState(existing?.subject ?? '')
  const [body, setBody] = useState(existing?.body ?? '')
  const [at, setAt] = useState(toLocalInput(existing?.at ?? (scheduled ? new Date(Date.now() + 86400000).toISOString() : new Date().toISOString())))
  const [duration, setDuration] = useState<number | ''>(existing?.durationMin ?? (initialKind === 'meeting' ? 30 : ''))
  const [direction, setDirection] = useState<'inbound' | 'outbound'>(existing?.direction ?? 'outbound')
  const [outcome, setOutcome] = useState(existing?.outcome ?? (scheduled ? 'Scheduled' : ''))
  const [links, setLinks] = useState<Ref[]>(initialLinks)
  useEffect(() => { if (engagementId && existingLinks.length) setLinks(existingLinks) }, [engagementId, existingLinks.length]) // eslint-disable-line react-hooks/exhaustive-deps

  const meta = ENGAGEMENT_META[kind]
  const isNote = kind === 'note'
  const save = () => {
    const subj = subject.trim() || (isNote ? body.trim().split('\n')[0]!.slice(0, 80) : '')
    if (!subj) return void toast.warning(isNote ? 'Write the note first' : 'Add a subject')
    const atIso = fromLocalInput(at)
    const input = {
      kind,
      subject: subj,
      body: body.trim() || undefined,
      at: atIso,
      durationMin: duration === '' ? undefined : Number(duration),
      direction: isNote || kind === 'meeting' ? undefined : direction,
      outcome: outcome || undefined,
      scheduled: new Date(atIso).getTime() > Date.now() && (kind === 'meeting' || kind === 'call'),
    }
    if (existing) {
      updateEngagement(existing.id, input)
      syncLinks({ kind: 'engagement', id: existing.id }, links)
      toast.success(`${meta.label} updated`)
    } else {
      logEngagement(input, links)
      toast.success(input.scheduled ? `${meta.label} scheduled` : `${meta.label} logged`)
    }
    onClose()
  }

  return (
    <Modal open onClose={onClose} title={existing ? `Edit ${meta.label.toLowerCase()}` : scheduled ? `Schedule a ${meta.label.toLowerCase()}` : isNote ? 'Add a note' : `Log ${meta.label.toLowerCase()}`} size="md"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}>{existing ? 'Save' : scheduled ? 'Schedule' : isNote ? 'Add note' : 'Log'}</Button></>}>
      <div className="space-y-3.5">
        {!existing && !isNote && (
          <div className="scroll-thin overflow-x-auto">
            <Segmented
              value={kind}
              onChange={(k) => { setKind(k); setOutcome('') }}
              options={(['email', 'call', 'meeting', 'whatsapp', 'sms', 'linkedin', 'postal'] as EngagementKind[]).map((k) => ({ id: k, label: ENGAGEMENT_META[k].label, icon: ENGAGEMENT_META[k].icon }))}
            />
          </div>
        )}
        {!isNote && <Field label="Subject" required><Input data-autofocus value={subject} onChange={(e) => setSubject(e.target.value)} placeholder={kind === 'meeting' ? 'Discovery call with…' : 'What was it about?'} /></Field>}
        <Field label={isNote ? 'Note' : 'Details'}><Textarea data-autofocus={isNote || undefined} value={body} onChange={(e) => setBody(e.target.value)} rows={isNote ? 6 : 4} placeholder={isNote ? 'Write a note…' : 'Summary, next steps…'} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={kind === 'meeting' ? 'Starts' : 'When'}><DateTimePicker value={at} onChange={setAt} aria-label="When" clearable={false} /></Field>
          {(kind === 'call' || kind === 'meeting') && <Field label="Duration (minutes)"><Input type="number" min={0} value={duration} onChange={(e) => setDuration(e.target.value === '' ? '' : Number(e.target.value))} /></Field>}
          {!isNote && kind !== 'meeting' && (
            <Field label="Direction">
              <Select value={direction} onChange={(e) => setDirection(e.target.value as 'inbound' | 'outbound')}>
                <option value="outbound">Outbound (we contacted them)</option>
                <option value="inbound">Inbound (they contacted us)</option>
              </Select>
            </Field>
          )}
          {OUTCOMES[kind] && (
            <Field label="Outcome">
              <Select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
                <option value="">—</option>
                {OUTCOMES[kind]!.map((o) => <option key={o} value={o}>{o}</option>)}
              </Select>
            </Field>
          )}
        </div>
        <LinksField value={links} onChange={setLinks} />
      </div>
    </Modal>
  )
}
