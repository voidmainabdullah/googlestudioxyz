import { z } from 'zod'
import { DEFAULT_SUPPORT_SETTINGS, TICKET_PRIORITIES, TICKET_STATUSES, TICKET_STATUS_LABELS, type SupportSettings, type Ticket, type TicketEvent } from '#/lib/integrations/support'
import { ApiError } from '#/server/http'
import type { Actor } from './actor'

/** Native support tickets. All reads and writes are scoped to the verified user; the service client is used after that check. */
export const ATTACHMENT_BUCKET = 'support-attachments'
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

const dbFail = (what: string, e: { message: string } | null) => {
  if (e) {
    console.error(`[support] ${what}:`, e.message)
    throw new ApiError(500, 'db_error', 'The support request failed. Please try again.')
  }
}

export async function getSupportSettings(a: Actor): Promise<SupportSettings> {
  const { data, error } = await a.admin.from('support_settings').select('*').eq('user_id', a.userId).maybeSingle()
  dbFail('settings', error)
  if (!data) return { ...DEFAULT_SUPPORT_SETTINGS }
  return { mode: data.mode, categories: data.categories ?? DEFAULT_SUPPORT_SETTINGS.categories, emailToTicket: !!data.email_to_ticket, emailReplies: data.email_replies !== false }
}

export const SettingsInput = z.object({
  mode: z.enum(['native', 'zendesk', 'both']).optional(),
  categories: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
  emailToTicket: z.boolean().optional(),
  emailReplies: z.boolean().optional(),
})

export async function saveSupportSettings(a: Actor, p: z.infer<typeof SettingsInput>): Promise<SupportSettings> {
  const row: Record<string, unknown> = { user_id: a.userId, updated_at: new Date().toISOString() }
  if (p.mode) row.mode = p.mode
  if (p.categories) row.categories = [...new Set(p.categories)]
  if (p.emailToTicket !== undefined) row.email_to_ticket = p.emailToTicket
  if (p.emailReplies !== undefined) row.email_replies = p.emailReplies
  const { error } = await a.admin.from('support_settings').upsert(row, { onConflict: 'user_id' })
  dbFail('save settings', error)
  return getSupportSettings(a)
}

export const TicketFilters = z.object({
  status: z.enum(TICKET_STATUSES).optional(),
  priority: z.enum(TICKET_PRIORITIES).optional(),
  category: z.string().max(60).optional(),
  assignee: z.string().max(80).optional(),
  source: z.enum(['native', 'zendesk', 'email', 'whatsapp', 'form']).optional(),
  contact: z.string().max(80).optional(),
  company: z.string().max(80).optional(),
  q: z.string().max(120).optional(),
  unlinked: z.boolean().optional(),
})

export async function listTickets(a: Actor, f: z.infer<typeof TicketFilters>): Promise<Ticket[]> {
  let q = a.admin.from('support_tickets').select('*').eq('user_id', a.userId)
  if (f.status) q = q.eq('status', f.status)
  if (f.priority) q = q.eq('priority', f.priority)
  if (f.category) q = q.eq('category', f.category)
  if (f.assignee) q = f.assignee === '__none' ? q.is('assignee_id', null) : q.eq('assignee_id', f.assignee)
  if (f.source) q = q.eq('source', f.source)
  if (f.contact) q = q.eq('contact_ref', f.contact)
  if (f.company) q = q.eq('company_ref', f.company)
  if (f.unlinked) q = q.is('contact_ref', null)
  const term = (f.q ?? '').replace(/[%,()*\\]/g, ' ').trim()
  if (term) q = /^#?\d+$/.test(term) ? q.eq('number', Number(term.replace('#', ''))) : q.or(`subject.ilike.%${term}%,requester_email.ilike.%${term}%,requester_name.ilike.%${term}%`)
  const { data, error } = await q.order('updated_at', { ascending: false }).limit(500)
  dbFail('list', error)
  return (data as Ticket[]) ?? []
}

export async function getTicket(a: Actor, id: string): Promise<{ ticket: Ticket; events: TicketEvent[] }> {
  const { data: ticket, error } = await a.admin.from('support_tickets').select('*').eq('user_id', a.userId).eq('id', id).maybeSingle()
  dbFail('get', error)
  if (!ticket) throw new ApiError(404, 'not_found', 'That ticket was not found.')
  const { data: events, error: e2 } = await a.admin.from('support_ticket_events').select('*').eq('ticket_id', id).eq('user_id', a.userId).order('created_at', { ascending: true }).limit(1000)
  dbFail('events', e2)
  return { ticket: ticket as Ticket, events: (events as TicketEvent[]) ?? [] }
}

export const TicketInput = z.object({
  subject: z.string().trim().min(1).max(300),
  description: z.string().max(20_000).default(''),
  status: z.enum(TICKET_STATUSES).default('open'),
  priority: z.enum(TICKET_PRIORITIES).default('normal'),
  category: z.string().trim().max(60).nullable().optional(),
  assigneeId: z.string().max(80).nullable().optional(),
  assigneeName: z.string().max(120).nullable().optional(),
  requesterName: z.string().trim().max(160).nullable().optional(),
  requesterEmail: z.string().trim().max(200).nullable().optional(),
  requesterPhone: z.string().trim().max(40).nullable().optional(),
  contactRef: z.string().max(80).nullable().optional(),
  contactLabel: z.string().max(200).nullable().optional(),
  companyRef: z.string().max(80).nullable().optional(),
  companyLabel: z.string().max(200).nullable().optional(),
})
export type TicketInput = z.infer<typeof TicketInput>

export interface CreateExtra {
  source?: Ticket['source']
  author?: string
  zendeskId?: number
  zendeskUpdatedAt?: string
  createdAt?: string
}

export async function createTicket(a: Actor, t: TicketInput, x: CreateExtra = {}): Promise<Ticket> {
  const { data: num, error: ne } = await a.admin.rpc('next_ticket_number', { p_user: a.userId })
  dbFail('number', ne)
  const now = new Date().toISOString()
  const { data, error } = await a.admin
    .from('support_tickets')
    .insert({
      user_id: a.userId,
      number: num,
      subject: t.subject,
      description: t.description ?? '',
      status: t.status,
      priority: t.priority,
      category: t.category || null,
      assignee_id: t.assigneeId || null,
      assignee_name: t.assigneeName || null,
      requester_name: t.requesterName || null,
      requester_email: t.requesterEmail?.toLowerCase() || null,
      requester_phone: t.requesterPhone || null,
      contact_ref: t.contactRef || null,
      contact_label: t.contactLabel || null,
      company_ref: t.companyRef || null,
      company_label: t.companyLabel || null,
      source: x.source ?? 'native',
      zendesk_id: x.zendeskId ?? null,
      zendesk_updated_at: x.zendeskUpdatedAt ?? null,
      synced_at: x.zendeskId ? now : null,
      resolved_at: t.status === 'resolved' ? now : null,
      local_updated_at: now,
      ...(x.createdAt ? { created_at: x.createdAt } : {}),
    })
    .select('*')
    .single()
  dbFail('create', error)
  await addEventRow(a, data.id, { kind: 'created', body: x.source && x.source !== 'native' ? `Created from ${x.source}` : null, author: x.author ?? null })
  return data as Ticket
}

export const TicketPatch = TicketInput.partial()
export type TicketPatch = z.infer<typeof TicketPatch>

const COLS: Record<string, string> = { subject: 'subject', description: 'description', status: 'status', priority: 'priority', category: 'category', assigneeId: 'assignee_id', assigneeName: 'assignee_name', requesterName: 'requester_name', requesterEmail: 'requester_email', requesterPhone: 'requester_phone', contactRef: 'contact_ref', contactLabel: 'contact_label', companyRef: 'company_ref', companyLabel: 'company_label' }

/** Apply a change and write one history event per meaningful change. `fromSync` changes do not count as local edits. */
export async function updateTicket(a: Actor, id: string, p: TicketPatch, author: string | null, opts: { fromSync?: boolean; extra?: Record<string, unknown> } = {}): Promise<Ticket> {
  const { ticket: before } = await getTicket(a, id)
  const row: Record<string, unknown> = { ...(opts.extra ?? {}) }
  for (const [k, col] of Object.entries(COLS)) {
    const v = (p as Record<string, unknown>)[k]
    if (v !== undefined) row[col] = v === '' ? null : k === 'requesterEmail' && typeof v === 'string' ? v.toLowerCase() : v
  }
  if (p.status && p.status !== before.status) row.resolved_at = p.status === 'resolved' ? new Date().toISOString() : null
  if (!opts.fromSync) row.local_updated_at = new Date().toISOString()
  const { data, error } = await a.admin.from('support_tickets').update(row).eq('user_id', a.userId).eq('id', id).select('*').single()
  dbFail('update', error)
  const ev: { kind: TicketEvent['kind']; body: string }[] = []
  if (p.status && p.status !== before.status) ev.push({ kind: 'status', body: `Status: ${TICKET_STATUS_LABELS[before.status]} → ${TICKET_STATUS_LABELS[p.status]}` })
  if (p.priority && p.priority !== before.priority) ev.push({ kind: 'priority', body: `Priority: ${before.priority} → ${p.priority}` })
  if (p.assigneeId !== undefined && (p.assigneeId || null) !== before.assignee_id) ev.push({ kind: 'assign', body: p.assigneeId ? `Assigned to ${p.assigneeName ?? p.assigneeId}` : 'Unassigned' })
  if (p.category !== undefined && (p.category || null) !== before.category) ev.push({ kind: 'category', body: p.category ? `Category: ${p.category}` : 'Category cleared' })
  if ((p.contactRef !== undefined && (p.contactRef || null) !== before.contact_ref) || (p.companyRef !== undefined && (p.companyRef || null) !== before.company_ref)) ev.push({ kind: 'link', body: [p.contactLabel && `Linked to contact ${p.contactLabel}`, p.companyLabel && `Linked to company ${p.companyLabel}`].filter(Boolean).join(' · ') || 'Links updated' })
  for (const e of ev) await addEventRow(a, id, { kind: e.kind, body: e.body, author: opts.fromSync ? 'Zendesk sync' : author })
  return data as Ticket
}

export async function addEventRow(a: Actor, ticketId: string, e: { kind: TicketEvent['kind']; body?: string | null; author?: string | null; isPublic?: boolean; attachment?: TicketEvent['attachment']; zendeskCommentId?: number | null; createdAt?: string }): Promise<TicketEvent> {
  const { data, error } = await a.admin
    .from('support_ticket_events')
    .insert({ user_id: a.userId, ticket_id: ticketId, kind: e.kind, body: e.body ?? null, author: e.author ?? null, is_public: !!e.isPublic, attachment: e.attachment ?? null, zendesk_comment_id: e.zendeskCommentId ?? null, ...(e.createdAt ? { created_at: e.createdAt } : {}) })
    .select('*')
    .single()
  dbFail('event', error)
  return data as TicketEvent
}

export const CommentInput = z.object({ kind: z.enum(['comment', 'note']), body: z.string().trim().min(1).max(20_000), emailRequester: z.boolean().optional() })

/** A reply (public) or internal note. The first public reply sets first_response_at (response tracking). */
export async function addComment(a: Actor, ticketId: string, c: { kind: 'comment' | 'note'; body: string }, author: string | null): Promise<TicketEvent> {
  const { ticket } = await getTicket(a, ticketId)
  const ev = await addEventRow(a, ticketId, { kind: c.kind, body: c.body, author, isPublic: c.kind === 'comment' })
  const patch: Record<string, unknown> = { local_updated_at: new Date().toISOString() }
  if (c.kind === 'comment' && !ticket.first_response_at) patch.first_response_at = new Date().toISOString()
  await a.admin.from('support_tickets').update(patch).eq('id', ticketId).eq('user_id', a.userId)
  return ev
}

export async function addAttachment(a: Actor, ticketId: string, file: File, author: string | null): Promise<TicketEvent> {
  await getTicket(a, ticketId)
  if (!file.size) throw new ApiError(400, 'empty_file', 'That file is empty.')
  if (file.size > MAX_ATTACHMENT_BYTES) throw new ApiError(413, 'file_too_large', 'Attachments must be 10 MB or smaller.')
  const name = (file.name || 'file').replace(/[^\w.\- ]+/g, '_').slice(0, 120)
  const path = `${a.userId}/${ticketId}/${crypto.randomUUID()}-${name}`
  const { error } = await a.admin.storage.from(ATTACHMENT_BUCKET).upload(path, file, { contentType: file.type || 'application/octet-stream', upsert: false })
  if (error) {
    console.error('[support] upload:', error.message)
    throw new ApiError(500, 'upload_failed', 'The attachment could not be stored. Check that migration 0250 (support-attachments bucket) has been run.')
  }
  return addEventRow(a, ticketId, { kind: 'attachment', body: name, author, attachment: { name, size: file.size, type: file.type || 'application/octet-stream', path } })
}

export async function attachmentUrl(a: Actor, eventId: string): Promise<string> {
  const { data } = await a.admin.from('support_ticket_events').select('attachment').eq('id', eventId).eq('user_id', a.userId).maybeSingle()
  const path = (data?.attachment as { path?: string } | null)?.path
  if (!path || !path.startsWith(`${a.userId}/`)) throw new ApiError(404, 'not_found', 'That attachment was not found.')
  const { data: signed, error } = await a.admin.storage.from(ATTACHMENT_BUCKET).createSignedUrl(path, 300)
  if (error || !signed) throw new ApiError(500, 'db_error', 'Could not create a download link.')
  return signed.signedUrl
}

export const LinkInput = z.object({ items: z.array(z.object({ id: z.string().uuid(), contactRef: z.string().max(80).nullable(), contactLabel: z.string().max(200).nullable().optional(), companyRef: z.string().max(80).nullable().optional(), companyLabel: z.string().max(200).nullable().optional() })).max(200) })

/** Auto-link from the browser (contacts live there): only fills tickets that are not linked yet, so a manual link is never overwritten. */
export async function autoLinkTickets(a: Actor, items: z.infer<typeof LinkInput>['items']): Promise<number> {
  let n = 0
  for (const it of items) {
    const { data } = await a.admin.from('support_tickets').update({ contact_ref: it.contactRef, contact_label: it.contactLabel ?? null, company_ref: it.companyRef ?? null, company_label: it.companyLabel ?? null }).eq('user_id', a.userId).eq('id', it.id).is('contact_ref', null).select('id')
    if (data?.length) {
      n++
      await addEventRow(a, it.id, { kind: 'link', body: [it.contactLabel && `Linked to contact ${it.contactLabel}`, it.companyLabel && `company ${it.companyLabel}`].filter(Boolean).join(' · ') || 'Linked automatically', author: 'Auto-link' })
    }
  }
  return n
}
