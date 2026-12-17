import type { RpcClient } from './repository'

/**
 * Outbox worker. Domain events are written in the same transaction as the change that caused them (crm_emit, migration 0500);
 * this drains them: claim a batch with a lease (two workers never get the same event), RE-VERIFY each one against the database
 * (workspace still there, actor still a member allowed to read it, entity version now), then deliver and mark it done, or
 * schedule a retry with backoff. It runs with the service role and is protected by CRON_SECRET at the route.
 *
 * Delivery today: the workspace's outgoing webhooks (settings.webhooks = [{ url, events?: string[] }]). Payloads are signed with
 * HMAC-SHA256 of the body using CRM_WEBHOOK_SECRET (header x-zedue-signature: sha256=<hex>). Event content is never logged.
 */
export interface OutboxEvent {
  eventId: string
  workspaceId: string
  type: string
  moduleId: string | null
  entityId: string | null
  version: number | null
  actorId: string | null
  changedFields: string[] | null
  after: unknown
  /** the record's data before the change (record.updated); migration 0800 */
  before?: Record<string, unknown> | null
  occurredAt: string
  attempts: number
  /** the writer's mutation id (migration 0750); data flow writes carry their cascade chain here */
  correlationId?: string | null
}

export interface Webhook {
  url: string
  events?: string[]
}

export interface DrainResult {
  claimed: number
  delivered: number
  skipped: number
  failed: number
  outcomes: { eventId: string; outcome: 'delivered' | 'no_subscribers' | 'refused' | 'retry'; reason?: string }[]
}

const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[.*\])$/i

/** Only public https endpoints: no plain http, no localhost, private ranges, link-local metadata addresses or raw IPv6. */
export function isSafeWebhookUrl(raw: string): boolean {
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && !u.username && !u.password && !PRIVATE_HOST.test(u.hostname)
  } catch {
    return false
  }
}

async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function rpc<T>(db: RpcClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args)
  if (error) throw new Error(`${fn}: ${error.code ?? ''} ${(error.message ?? '').slice(0, 120)}`)
  return data as T
}

export interface DrainOptions {
  worker: string
  limit?: number
  signingSecret?: string
  /** the workspace's webhooks; injectable for tests */
  webhooksFor: (workspaceId: string) => Promise<Webhook[]>
  fetch?: typeof fetch
  timeoutMs?: number
  /**
   * In-process consumers that run before webhooks (the data flow engine). `ok: false` retries the event (or refuses it for good
   * with `final`); a throw also retries it. Webhooks are only delivered once this has succeeded, so a retry never doubles them.
   */
  beforeDeliver?: (e: OutboxEvent) => Promise<{ ok: boolean; final?: boolean; reason?: string }>
}

export async function drainOutbox(admin: RpcClient, o: DrainOptions): Promise<DrainResult> {
  const f = o.fetch ?? fetch
  const events = await rpc<OutboxEvent[]>(admin, 'crm_outbox_claim', { p_worker: o.worker, p_limit: o.limit ?? 50, p_lease_seconds: 120 })
  const res: DrainResult = { claimed: events.length, delivered: 0, skipped: 0, failed: 0, outcomes: [] }
  const hooksCache = new Map<string, Webhook[]>()
  const complete = (e: OutboxEvent, ok: boolean, error?: string, maxAttempts = 8) =>
    rpc(admin, 'crm_outbox_complete', { p_event_id: e.eventId, p_ok: ok, p_error: error ?? null, p_retry_seconds: 60, p_max_attempts: maxAttempts })

  for (const e of events) {
    const check = await rpc<{ ok: boolean; reason?: string; stale?: boolean; currentVersion?: number | null; exists?: boolean }>(admin, 'crm_outbox_verify', { p_event_id: e.eventId })
    if (!check.ok) {
      // the actor lost access or the workspace is gone: the event must not be acted on any more (final, no retry)
      await complete(e, false, `refused: ${check.reason}`, 0)
      res.failed += 1
      res.outcomes.push({ eventId: e.eventId, outcome: 'refused', reason: check.reason })
      continue
    }
    if (o.beforeDeliver) {
      let r: { ok: boolean; final?: boolean; reason?: string }
      try {
        r = await o.beforeDeliver(e)
      } catch (err) {
        r = { ok: false, reason: `consumer_failed: ${err instanceof Error ? err.message.slice(0, 200) : 'error'}` }
      }
      if (!r.ok) {
        await complete(e, false, r.reason, r.final ? 0 : 8)
        res.failed += 1
        res.outcomes.push({ eventId: e.eventId, outcome: r.final ? 'refused' : 'retry', reason: r.reason })
        continue
      }
    }
    if (!hooksCache.has(e.workspaceId)) hooksCache.set(e.workspaceId, (await o.webhooksFor(e.workspaceId)).filter((h) => isSafeWebhookUrl(h.url)))
    const hooks = (hooksCache.get(e.workspaceId) ?? []).filter((h) => !h.events?.length || h.events.includes(e.type))
    if (!hooks.length) {
      await complete(e, true)
      res.skipped += 1
      res.outcomes.push({ eventId: e.eventId, outcome: 'no_subscribers' })
      continue
    }
    if (!o.signingSecret) {
      await complete(e, false, 'CRM_WEBHOOK_SECRET is not set')
      res.failed += 1
      res.outcomes.push({ eventId: e.eventId, outcome: 'retry', reason: 'signing_secret_missing' })
      continue
    }
    const body = JSON.stringify({
      id: e.eventId, type: e.type, workspaceId: e.workspaceId, moduleId: e.moduleId, entityId: e.entityId, version: e.version,
      currentVersion: check.currentVersion ?? null, stale: check.stale ?? false, changedFields: e.changedFields ?? [], occurredAt: e.occurredAt,
    })
    const signature = `sha256=${await hmacHex(o.signingSecret, body)}`
    let failure: string | undefined
    for (const h of hooks) {
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? 10_000)
      try {
        const r = await f(h.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-zedue-event': e.type, 'x-zedue-delivery': e.eventId, 'x-zedue-signature': signature }, body, signal: ctl.signal, redirect: 'manual' })
        if (!r.ok) failure = `HTTP ${r.status}`
      } catch {
        failure = 'unreachable'
      } finally {
        clearTimeout(timer)
      }
    }
    await complete(e, !failure, failure)
    if (failure) {
      res.failed += 1
      res.outcomes.push({ eventId: e.eventId, outcome: 'retry', reason: failure })
    } else {
      res.delivered += 1
      res.outcomes.push({ eventId: e.eventId, outcome: 'delivered' })
    }
  }
  return res
}
