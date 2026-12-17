/** iCalendar (RFC 5545) invitations, attached to confirmation / invitation emails so any calendar app can add the meeting. */
export interface IcsEvent {
  uid: string
  start: Date
  end: Date
  title: string
  description?: string
  location?: string
  url?: string
  organizer?: { name?: string; email: string }
  attendees?: { name?: string; email: string }[]
  method?: 'REQUEST' | 'CANCEL'
  sequence?: number
  rrule?: string
  stamp?: Date
}

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, (m) => `\\${m}`)
const cn = (name?: string) => (name ? `;CN="${name.replace(/["\r\n]/g, '')}"` : '')

/** Lines longer than 75 octets are folded, as the spec requires. */
function fold(line: string): string {
  if (line.length <= 74) return line
  const out: string[] = []
  for (let i = 0; i < line.length; i += 73) out.push((i ? ' ' : '') + line.slice(i, i + 73))
  return out.join('\r\n')
}

export function buildIcs(e: IcsEvent): string {
  const method = e.method ?? 'REQUEST'
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Zedue//Scheduling//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    `UID:${e.uid}`,
    `DTSTAMP:${stamp(e.stamp ?? new Date())}`,
    `DTSTART:${stamp(e.start)}`,
    `DTEND:${stamp(e.end)}`,
    `SEQUENCE:${e.sequence ?? 0}`,
    `SUMMARY:${esc(e.title)}`,
    `STATUS:${method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`,
  ]
  if (e.rrule) lines.push(e.rrule)
  if (e.description) lines.push(`DESCRIPTION:${esc(e.description)}`)
  if (e.location) lines.push(`LOCATION:${esc(e.location)}`)
  if (e.url) lines.push(`URL:${e.url}`)
  if (e.organizer) lines.push(`ORGANIZER${cn(e.organizer.name)}:mailto:${e.organizer.email}`)
  for (const a of e.attendees ?? []) lines.push(`ATTENDEE${cn(a.name)};ROLE=REQ-PARTICIPANT;RSVP=TRUE:mailto:${a.email}`)
  lines.push('END:VEVENT', 'END:VCALENDAR')
  return lines.map(fold).join('\r\n') + '\r\n'
}
