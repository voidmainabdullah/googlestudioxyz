/** Support tickets: shared types plus the pure rules for syncing with Zendesk (status mapping, dedupe, conflicts). */

export const TICKET_STATUSES = ['open', 'pending', 'in_progress', 'resolved'] as const
export type TicketStatus = (typeof TICKET_STATUSES)[number]
export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = { open: 'Open', pending: 'Pending', in_progress: 'In Progress', resolved: 'Resolved' }
export const TICKET_STATUS_COLORS: Record<TicketStatus, string> = { open: '#3ea1ff', pending: '#ffa800', in_progress: '#7b68ee', resolved: '#34a853' }

export const TICKET_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
export type TicketPriority = (typeof TICKET_PRIORITIES)[number]
export const TICKET_PRIORITY_LABELS: Record<TicketPriority, string> = { low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' }
export const TICKET_PRIORITY_COLORS: Record<TicketPriority, string> = { low: '#8a8f98', normal: '#3ea1ff', high: '#ff7a59', urgent: '#ff5c8a' }

export type SupportMode = 'native' | 'zendesk' | 'both'
export const SUPPORT_MODE_LABELS: Record<SupportMode, string> = { native: 'Zedue tickets only', zendesk: 'Zendesk only', both: 'Both, kept in sync' }

export interface SupportSettings {
  mode: SupportMode
  categories: string[]
  /** inbound email creates tickets (needs a connected email provider) */
  emailToTicket: boolean
  /** a public reply is also emailed to the requester */
  emailReplies: boolean
}
export const DEFAULT_SUPPORT_SETTINGS: SupportSettings = { mode: 'native', categories: ['General', 'Billing', 'Technical', 'Account', 'Feature request'], emailToTicket: false, emailReplies: true }

export interface Ticket {
  id: string
  number: number
  subject: string
  description: string
  status: TicketStatus
  priority: TicketPriority
  category: string | null
  assignee_id: string | null
  assignee_name: string | null
  requester_name: string | null
  requester_email: string | null
  requester_phone: string | null
  contact_ref: string | null
  company_ref: string | null
  contact_label: string | null
  company_label: string | null
  source: 'native' | 'zendesk' | 'email' | 'whatsapp' | 'form'
  zendesk_id: number | null
  zendesk_updated_at: string | null
  local_updated_at: string
  synced_at: string | null
  first_response_at: string | null
  resolved_at: string | null
  created_at: string
  updated_at: string
}

export type TicketEventKind = 'created' | 'comment' | 'note' | 'status' | 'priority' | 'assign' | 'category' | 'attachment' | 'link' | 'sync' | 'email'
export interface TicketEvent {
  id: string
  ticket_id: string
  kind: TicketEventKind
  body: string | null
  author: string | null
  is_public: boolean
  attachment: { name: string; size: number; type: string; path: string } | null
  zendesk_comment_id: number | null
  created_at: string
}

// ---------------------------------------------------------------- Zendesk mapping

export type ZendeskStatus = 'new' | 'open' | 'pending' | 'hold' | 'solved' | 'closed'
export function fromZendeskStatus(s: string): TicketStatus {
  switch (s) {
    case 'pending':
      return 'pending'
    case 'hold':
      return 'in_progress'
    case 'solved':
    case 'closed':
      return 'resolved'
    default:
      return 'open'
  }
}
export function toZendeskStatus(s: TicketStatus): ZendeskStatus {
  return s === 'pending' ? 'pending' : s === 'in_progress' ? 'hold' : s === 'resolved' ? 'solved' : 'open'
}
export const fromZendeskPriority = (p: string | null | undefined): TicketPriority => (p === 'low' || p === 'high' || p === 'urgent' ? p : 'normal')

export type ConflictRule = 'newest_wins' | 'zendesk_wins' | 'native_wins'

/**
 * Which side's fields to keep when a linked ticket is seen during sync.
 * `localChanged` / `remoteChanged`: whether each side changed since the last sync. Only a change on both sides is a conflict.
 */
export function resolveConflict(o: { localChanged: boolean; remoteChanged: boolean; localAt: string; remoteAt: string; rule: ConflictRule }): 'local' | 'remote' | 'none' {
  if (!o.localChanged && !o.remoteChanged) return 'none'
  if (o.localChanged && !o.remoteChanged) return 'local'
  if (!o.localChanged && o.remoteChanged) return 'remote'
  if (o.rule === 'zendesk_wins') return 'remote'
  if (o.rule === 'native_wins') return 'local'
  return Date.parse(o.remoteAt) >= Date.parse(o.localAt) ? 'remote' : 'local'
}

const normSubject = (s: string) => s.toLowerCase().replace(/^(re|fw|fwd):\s*/g, '').replace(/\s+/g, ' ').trim()

/** The existing ticket a Zendesk ticket is the same as: by Zendesk id, then (optionally) unlinked ticket with same requester + subject. */
export function findDuplicate<T extends Pick<Ticket, 'id' | 'zendesk_id' | 'requester_email' | 'subject'>>(existing: T[], z: { id: number; requesterEmail?: string | null; subject: string }, dedupe: 'zendesk_id' | 'requester_subject'): T | undefined {
  const byId = existing.find((t) => t.zendesk_id === z.id)
  if (byId || dedupe === 'zendesk_id') return byId
  const email = (z.requesterEmail ?? '').toLowerCase()
  if (!email) return undefined
  return existing.find((t) => t.zendesk_id == null && (t.requester_email ?? '').toLowerCase() === email && normSubject(t.subject) === normSubject(z.subject))
}

/** Ticket number mentioned in an email subject: "Re: Printer broken [Ticket #42]". */
export function ticketNumberFromSubject(subject: string): number | null {
  const m = /\[Ticket #(\d{1,9})\]/i.exec(subject)
  return m ? Number(m[1]) : null
}
