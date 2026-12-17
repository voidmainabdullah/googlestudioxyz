import { getConnector, resolveSyncPrefs } from '#/lib/integrations/registry'
import { findDuplicate, fromZendeskPriority, fromZendeskStatus, resolveConflict, toZendeskStatus, type ConflictRule, type Ticket } from '#/lib/integrations/support'
import { ApiError } from '#/server/http'
import type { Actor } from './actor'
import { envValue, type IntegrationEnv } from './env'
import { getConnection, logEvent, markError, readCredentials, saveConnection, type ConnectionRow } from './store'
import { addEventRow, createTicket, getSupportSettings, updateTicket } from './tickets'

/**
 * Zendesk Support API (API token auth). Tickets are pulled with the incremental cursor export and pushed with the Tickets API,
 * following the sync rules saved on the connection (direction, conflict rule, dedupe, closed tickets, comments).
 */
export const PROVIDER = 'zendesk'
const PULL_PAGES = 4
const COMMENT_TICKETS = 15
const PUSH_LIMIT = 20
const FIRST_SYNC_DAYS = 90

export interface ZendeskCreds {
  subdomain: string
  email: string
  api_token: string
  webhook_secret?: string
}

export interface ZTicket {
  id: number
  subject: string | null
  description: string | null
  status: string
  priority: string | null
  requester_id: number | null
  assignee_id: number | null
  created_at: string
  updated_at: string
  tags?: string[]
}
interface ZUser {
  id: number
  name: string
  email: string | null
  phone?: string | null
}

const SUBDOMAIN = /^[a-z0-9][a-z0-9-]{0,62}$/i

/** Credentials typed in on the Integrations page, falling back to ZENDESK_* env vars for anything left empty. */
export function zendeskCredsFrom(fields: Record<string, string>, ie: IntegrationEnv, existing?: Partial<ZendeskCreds> | null): ZendeskCreds {
  const pick = (k: keyof ZendeskCreds, env: string) => (fields[k] ?? '').trim() || (existing?.[k] ?? '') || envValue(ie, env)
  const subdomain = pick('subdomain', 'ZENDESK_SUBDOMAIN').replace(/^https?:\/\//, '').replace(/\.zendesk\.com.*$/, '')
  const creds = { subdomain, email: pick('email', 'ZENDESK_EMAIL'), api_token: pick('api_token', 'ZENDESK_API_TOKEN'), webhook_secret: pick('webhook_secret', 'ZENDESK_WEBHOOK_SIGNING_SECRET') || undefined }
  if (!SUBDOMAIN.test(creds.subdomain)) throw new ApiError(400, 'validation_failed', 'Enter your Zendesk subdomain (the part before .zendesk.com).')
  if (!creds.email || !creds.api_token) throw new ApiError(400, 'validation_failed', 'Enter the agent email and an API token.')
  return creds
}

export class ZendeskClient {
  constructor(private c: ZendeskCreds, private f: typeof fetch = fetch) {}
  private get base() { return `https://${this.c.subdomain}.zendesk.com/api/v2` }
  async call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.f(`${this.base}${path}`, { method, headers: { authorization: `Basic ${btoa(`${this.c.email}/token:${this.c.api_token}`)}`, 'content-type': 'application/json', accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    if (res.status === 429) throw new ApiError(429, 'rate_limited', `Zendesk is rate limiting requests. Try again in ${res.headers.get('retry-after') ?? 'a minute'} seconds.`)
    const data = (await res.json().catch(() => ({}))) as any
    if (!res.ok) {
      const msg = typeof data.error === 'string' ? `${data.error}${data.description ? `: ${data.description}` : ''}` : (data.error?.message ?? data.description ?? `HTTP ${res.status}`)
      throw new ApiError(res.status === 401 || res.status === 403 ? 409 : 502, res.status === 401 || res.status === 403 ? 'reconnect_required' : 'zendesk_error', `Zendesk: ${String(msg).slice(0, 240)}`, { provider: PROVIDER })
    }
    return data as T
  }
  me() { return this.call<{ user: { id: number; name: string; email: string; role: string } }>('GET', '/users/me.json') }
  incremental(cursor: string | null, startTime: number) {
    return this.call<{ tickets: ZTicket[]; users?: ZUser[]; after_cursor: string | null; end_of_stream: boolean }>('GET', cursor ? `/incremental/tickets/cursor.json?cursor=${encodeURIComponent(cursor)}&include=users` : `/incremental/tickets/cursor.json?start_time=${startTime}&include=users`)
  }
  comments(id: number) { return this.call<{ comments: { id: number; body: string; public: boolean; author_id: number; created_at: string }[]; users?: ZUser[] }>('GET', `/tickets/${id}/comments.json?include=users`) }
  create(t: Record<string, unknown>) { return this.call<{ ticket: ZTicket }>('POST', '/tickets.json', { ticket: t }) }
  update(id: number, t: Record<string, unknown>) { return this.call<{ ticket: ZTicket }>('PUT', `/tickets/${id}.json`, { ticket: t }) }
}

export async function verifyZendesk(creds: ZendeskCreds, f: typeof fetch = fetch) {
  const me = await new ZendeskClient(creds, f).me()
  if (me.user.role === 'end-user') throw new ApiError(400, 'validation_failed', 'That Zendesk user is an end user. Use an agent or admin account to create the API token.')
  return me.user
}

async function loadZendesk(a: Actor, ie: IntegrationEnv, f: typeof fetch) {
  const row = await getConnection(a.admin, a.userId, PROVIDER)
  if (!row || row.status === 'disconnected' || row.status === 'pending') throw new ApiError(409, 'not_connected', 'Zendesk is not connected. Connect it on the Integrations page first.', { provider: PROVIDER })
  const creds = await readCredentials<ZendeskCreds>(ie, row)
  if (!creds) throw new ApiError(409, 'reconnect_required', 'Reconnect Zendesk.', { provider: PROVIDER })
  const prefs = resolveSyncPrefs(getConnector(PROVIDER)?.syncOptions, row.sync_prefs)
  return { row, client: new ZendeskClient(creds, f), prefs, creds }
}

const zFields = (z: ZTicket, users: Map<number, ZUser>) => {
  const req = z.requester_id ? users.get(z.requester_id) : undefined
  const asg = z.assignee_id ? users.get(z.assignee_id) : undefined
  return {
    subject: (z.subject || `Zendesk ticket #${z.id}`).slice(0, 300),
    description: (z.description ?? '').slice(0, 20_000),
    status: fromZendeskStatus(z.status),
    priority: fromZendeskPriority(z.priority),
    requesterName: req?.name ?? null,
    requesterEmail: req?.email ?? null,
    requesterPhone: req?.phone ?? null,
    assigneeId: z.assignee_id ? `zendesk:${z.assignee_id}` : null,
    assigneeName: asg?.name ?? null,
  }
}

export const toZendeskTicket = (t: Pick<Ticket, 'subject' | 'description' | 'status' | 'priority' | 'requester_email' | 'requester_name'>, create: boolean) => ({
  subject: t.subject,
  status: toZendeskStatus(t.status),
  priority: t.priority,
  ...(create ? { comment: { body: t.description || t.subject }, ...(t.requester_email ? { requester: { email: t.requester_email, name: t.requester_name || t.requester_email } } : {}) } : {}),
})

export interface SyncReport {
  pulled: number
  created: number
  updated: number
  pushed: number
  conflicts: number
  comments: number
  skipped: number
  errors: string[]
}

/** Push one Zedue ticket to Zendesk now (create or update). Used on write in "Zendesk only" / "Both" modes and by the sync run. */
export async function pushTicket(a: Actor, ie: IntegrationEnv, t: Ticket, f: typeof fetch = fetch): Promise<Ticket> {
  const { client, prefs } = await loadZendesk(a, ie, f)
  if (prefs.direction === 'pull') return t
  const now = new Date().toISOString()
  if (t.zendesk_id == null) {
    const { ticket: z } = await client.create(toZendeskTicket(t, true))
    const { data } = await a.admin.from('support_tickets').update({ zendesk_id: z.id, zendesk_updated_at: z.updated_at, synced_at: now }).eq('id', t.id).eq('user_id', a.userId).select('*').single()
    await addEventRow(a, t.id, { kind: 'sync', body: `Created Zendesk ticket #${z.id}`, author: 'Zendesk sync' })
    return data as Ticket
  }
  const { ticket: z } = await client.update(t.zendesk_id, toZendeskTicket(t, false))
  const { data } = await a.admin.from('support_tickets').update({ zendesk_updated_at: z.updated_at, synced_at: now }).eq('id', t.id).eq('user_id', a.userId).select('*').single()
  return data as Ticket
}

/** Send a Zedue reply / internal note to the linked Zendesk ticket. */
export async function pushComment(a: Actor, ie: IntegrationEnv, t: Ticket, body: string, isPublic: boolean, f: typeof fetch = fetch) {
  const { client, prefs } = await loadZendesk(a, ie, f)
  if (prefs.direction === 'pull' || !prefs.sync_comments || t.zendesk_id == null) return
  // the copy Zendesk stores is matched back to this event by its body on the next pull, so it is never imported twice
  const { ticket: z } = await client.update(t.zendesk_id, { comment: { body, public: isPublic } })
  await a.admin.from('support_tickets').update({ zendesk_updated_at: z.updated_at, synced_at: new Date().toISOString() }).eq('id', t.id)
}

export async function syncZendesk(a: Actor, ie: IntegrationEnv, f: typeof fetch = fetch): Promise<SyncReport> {
  const settings = await getSupportSettings(a)
  if (settings.mode === 'native') throw new ApiError(409, 'sync_disabled', 'Support is set to "Zedue tickets only". Choose "Zendesk only" or "Both" to sync.')
  const { row, client, prefs } = await loadZendesk(a, ie, f)
  const report: SyncReport = { pulled: 0, created: 0, updated: 0, pushed: 0, conflicts: 0, comments: 0, skipped: 0, errors: [] }
  const rule = prefs.conflict as ConflictRule
  const dedupe = prefs.dedupe as 'zendesk_id' | 'requester_subject'
  const { data: localRows } = await a.admin.from('support_tickets').select('*').eq('user_id', a.userId).limit(5000)
  const local = (localRows as Ticket[]) ?? []
  const seen = new Set<string>()
  const commentQueue: { ticketId: string; zid: number; description: string }[] = []

  try {
    if (prefs.direction !== 'push') {
      let cursor = row.sync_cursor
      const start = Math.floor(Date.now() / 1000) - FIRST_SYNC_DAYS * 86400
      for (let page = 0; page < PULL_PAGES; page++) {
        const res = await client.incremental(cursor, start)
        const users = new Map((res.users ?? []).map((u) => [u.id, u]))
        for (const z of res.tickets) {
          report.pulled++
          if ((z as { status: string }).status === 'deleted') continue
          const fields = zFields(z, users)
          const existing = findDuplicate(local, { id: z.id, requesterEmail: fields.requesterEmail, subject: fields.subject }, dedupe)
          if (!existing) {
            if (!prefs.import_closed && fields.status === 'resolved') {
              report.skipped++
              continue
            }
            const t = await createTicket(a, { ...fields, category: null }, { source: 'zendesk', author: 'Zendesk sync', zendeskId: z.id, zendeskUpdatedAt: z.updated_at, createdAt: z.created_at })
            local.push(t)
            seen.add(t.id)
            report.created++
            commentQueue.push({ ticketId: t.id, zid: z.id, description: fields.description })
            continue
          }
          seen.add(existing.id)
          const localChanged = !existing.synced_at || Date.parse(existing.local_updated_at) > Date.parse(existing.synced_at) + 1000
          const remoteChanged = !existing.zendesk_updated_at || Date.parse(z.updated_at) > Date.parse(existing.zendesk_updated_at)
          const side = resolveConflict({ localChanged, remoteChanged, localAt: existing.local_updated_at, remoteAt: z.updated_at, rule })
          if (localChanged && remoteChanged) report.conflicts++
          const link = { zendesk_id: z.id, zendesk_updated_at: z.updated_at, synced_at: new Date().toISOString() }
          if (side === 'remote') {
            await updateTicket(a, existing.id, fields, null, { fromSync: true, extra: link })
            if (localChanged) await addEventRow(a, existing.id, { kind: 'sync', body: `Changed on both sides; kept the Zendesk version (${rule.replace('_', ' ')}).`, author: 'Zendesk sync' })
            report.updated++
            commentQueue.push({ ticketId: existing.id, zid: z.id, description: fields.description })
          } else if (side === 'local' && prefs.direction === 'two_way') {
            const { data } = await a.admin.from('support_tickets').update(link).eq('id', existing.id).select('*').single()
            await pushTicket(a, ie, data as Ticket, f)
            if (remoteChanged) await addEventRow(a, existing.id, { kind: 'sync', body: `Changed on both sides; kept the Zedue version (${rule.replace('_', ' ')}).`, author: 'Zendesk sync' })
            report.pushed++
          } else {
            await a.admin.from('support_tickets').update(existing.zendesk_id == null ? link : { zendesk_updated_at: z.updated_at }).eq('id', existing.id)
            if (existing.zendesk_id == null) await addEventRow(a, existing.id, { kind: 'sync', body: `Matched to Zendesk ticket #${z.id} (no duplicate created).`, author: 'Zendesk sync' })
          }
        }
        cursor = res.after_cursor ?? cursor
        if (res.end_of_stream || !res.after_cursor) break
      }
      await saveConnection(a.admin, a.userId, PROVIDER, { sync_cursor: cursor })
    }

    if (prefs.sync_comments) {
      for (const q of commentQueue.slice(0, COMMENT_TICKETS)) {
        const res = await client.comments(q.zid)
        const users = new Map((res.users ?? []).map((u) => [u.id, u]))
        const { data: existingEv } = await a.admin.from('support_ticket_events').select('id, body, zendesk_comment_id, kind').eq('ticket_id', q.ticketId)
        const known = new Set((existingEv ?? []).map((e) => e.zendesk_comment_id).filter(Boolean))
        for (const [i, c] of res.comments.entries()) {
          if (known.has(c.id)) continue
          if (i === 0 && c.body.trim() === q.description.trim()) continue
          const mine = (existingEv ?? []).find((e) => e.zendesk_comment_id == null && (e.kind === 'comment' || e.kind === 'note') && (e.body ?? '').trim() === c.body.trim())
          if (mine) {
            await a.admin.from('support_ticket_events').update({ zendesk_comment_id: c.id }).eq('id', mine.id)
            continue
          }
          await addEventRow(a, q.ticketId, { kind: c.public ? 'comment' : 'note', body: c.body.slice(0, 20_000), author: users.get(c.author_id)?.name ?? 'Zendesk', isPublic: c.public, zendeskCommentId: c.id, createdAt: c.created_at })
          report.comments++
        }
      }
    }

    if (prefs.direction !== 'pull') {
      const pending = local.filter((t) => !seen.has(t.id) && (t.zendesk_id == null ? t.source !== 'zendesk' : !t.synced_at || Date.parse(t.local_updated_at) > Date.parse(t.synced_at) + 1000))
      for (const t of pending.slice(0, PUSH_LIMIT)) {
        try {
          await pushTicket(a, ie, t, f)
          report.pushed++
        } catch (e) {
          report.errors.push(`#${t.number}: ${e instanceof Error ? e.message : 'push failed'}`)
        }
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Zendesk sync failed.'
    if (e instanceof ApiError && e.code === 'reconnect_required') await markError(a.admin, a.userId, PROVIDER, msg)
    else await logEvent(a.admin, a.userId, PROVIDER, 'error', msg)
    throw e
  }
  await saveConnection(a.admin, a.userId, PROVIDER, { last_sync_at: new Date().toISOString(), status: 'connected', last_error: null, last_error_at: null })
  await logEvent(a.admin, a.userId, PROVIDER, report.errors.length ? 'warning' : 'info', `Sync: ${report.pulled} pulled, ${report.created} new, ${report.updated} updated, ${report.pushed} pushed, ${report.conflicts} conflicts, ${report.comments} comments${report.errors.length ? `, ${report.errors.length} errors` : ''}.`)
  return report
}

/** Connection rows whose webhook key matches (for the Zendesk webhook endpoint). */
export async function connectionByWebhookKey(a: Pick<Actor, 'admin'>, key: string): Promise<ConnectionRow | null> {
  const { data } = await a.admin.from('integration_connections').select('*').eq('provider', PROVIDER).eq('config->>webhook_key', key).neq('status', 'disconnected').maybeSingle()
  return (data as ConnectionRow | null) ?? null
}
