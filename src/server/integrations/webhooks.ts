import { resolveSyncPrefs, getConnector } from '#/lib/integrations/registry'
import { ticketNumberFromSubject } from '#/lib/integrations/support'
import { adminClient } from '#/server/context'
import { readConfig } from '#/server/env'
import { ApiError, json, setupRequired } from '#/server/http'
import './index'
import { onInboundEmail, onInboundWhatsApp } from './automation'
import { safeEqual, verifyMetaSignature, verifyZendeskSignature } from './crypto'
import { emailProvider, isEmailProvider } from './email'
import { envValue, readIntegrationEnv } from './env'
import { logEvent, readCredentials, type ConnectionRow } from './store'
import { addEventRow, createTicket, getSupportSettings } from './tickets'
import { processWebhook } from './whatsapp'
import { connectionByWebhookKey, syncZendesk, type ZendeskCreds } from './zendesk'

/** Public webhook endpoints. Nothing is trusted before its signature / secret is verified. */

// ---------------------------------------------------------------- WhatsApp (Meta)

/** GET: Meta's subscription handshake. Echo hub.challenge only when hub.verify_token matches WHATSAPP_WEBHOOK_VERIFY_TOKEN. */
export function whatsappVerify(request: Request): Response {
  const ie = readIntegrationEnv()
  if (!ie.meta.verifyToken) throw setupRequired(['WHATSAPP_WEBHOOK_VERIFY_TOKEN'])
  const u = new URL(request.url)
  const mode = u.searchParams.get('hub.mode')
  const token = u.searchParams.get('hub.verify_token') ?? ''
  const challenge = u.searchParams.get('hub.challenge') ?? ''
  if (mode === 'subscribe' && safeEqual(token, ie.meta.verifyToken)) return new Response(challenge, { status: 200, headers: { 'content-type': 'text/plain' } })
  return new Response('Forbidden', { status: 403 })
}

/** POST: verify X-Hub-Signature-256 with META_APP_SECRET against the raw body, then store messages and statuses. */
export async function whatsappReceive(request: Request): Promise<Response> {
  const ie = readIntegrationEnv()
  if (!ie.meta.appSecret) throw setupRequired(['META_APP_SECRET'])
  const raw = await request.text()
  if (!(await verifyMetaSignature(ie.meta.appSecret, raw, request.headers.get('x-hub-signature-256')))) throw new ApiError(401, 'invalid_signature', 'The webhook signature could not be verified.')
  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    throw new ApiError(400, 'bad_request', 'The webhook body was not JSON.')
  }
  const admin = adminClient(readConfig())
  const out = await processWebhook(admin, payload)
  for (const i of out.inbound) {
    try {
      await onInboundWhatsApp({ admin, userId: i.userId }, ie, i.conversation, i.message)
    } catch (e) {
      await logEvent(admin, i.userId, 'whatsapp', 'error', `Auto-reply failed: ${e instanceof Error ? e.message : 'unknown error'}`)
    }
  }
  return json({ ok: true, received: out.inbound.length, statuses: out.statuses })
}

// ---------------------------------------------------------------- inbound email

const AUTOMATED = /(^|[^a-z])(no-?reply|mailer-daemon|postmaster|bounce)/i

/** POST /api/webhooks/email/<provider>/<inbound key>. The key is the user's private, random inbound secret. */
export async function emailInbound(request: Request, provider: string, key: string): Promise<Response> {
  if (!isEmailProvider(provider) || key.length < 20) throw new ApiError(404, 'not_found', 'Unknown inbound address.')
  const ie = readIntegrationEnv()
  const admin = adminClient(readConfig())
  const { data } = await admin.from('integration_connections').select('*').eq('provider', provider).eq('config->>inbound_key', key).neq('status', 'disconnected').maybeSingle()
  const row = data as ConnectionRow | null
  if (!row || !safeEqual(String((row.config as { inbound_key?: string }).inbound_key ?? ''), key)) throw new ApiError(404, 'not_found', 'Unknown inbound address.')
  const a = { admin, userId: row.user_id }
  const mail = await emailProvider(provider).parseInbound(request, ie)
  if (!mail.from) throw new ApiError(400, 'bad_request', 'The inbound email has no sender.')
  const { data: logged } = await admin.from('email_messages').insert({ user_id: a.userId, direction: 'in', provider, provider_message_id: mail.messageId ?? null, from_address: mail.from, to_address: mail.to || '(inbound)', subject: mail.subject.slice(0, 500), body_text: mail.text.slice(0, 50_000), body_html: mail.html?.slice(0, 100_000) ?? null, status: 'received', source: 'inbound' }).select('id').single()

  const prefs = resolveSyncPrefs(getConnector(provider)?.syncOptions, row.sync_prefs)
  const support = await getSupportSettings(a)
  let ticketId: string | null = null
  if (prefs.inbound_to_ticket || support.emailToTicket) {
    const n = ticketNumberFromSubject(mail.subject)
    const { data: existing } = n ? await admin.from('support_tickets').select('id, requester_email').eq('user_id', a.userId).eq('number', n).maybeSingle() : { data: null }
    if (existing && (existing.requester_email ?? '').toLowerCase() === mail.from.toLowerCase()) {
      // a requester's reply is not an agent response, so it must not set first_response_at
      await addEventRow(a, existing.id, { kind: 'comment', body: mail.text || '(empty email)', author: mail.fromName ?? mail.from, isPublic: true })
      await admin.from('support_tickets').update({ local_updated_at: new Date().toISOString() }).eq('id', existing.id)
      await admin.from('support_tickets').update({ status: 'open', resolved_at: null }).eq('id', existing.id).eq('status', 'pending')
      ticketId = existing.id
    } else {
      const t = await createTicket(a, { subject: mail.subject || '(no subject)', description: mail.text.slice(0, 20_000), status: 'open', priority: 'normal', requesterEmail: mail.from, requesterName: mail.fromName ?? null }, { source: 'email', author: mail.fromName ?? mail.from })
      ticketId = t.id
    }
    if (logged?.id) await admin.from('email_messages').update({ ticket_id: ticketId }).eq('id', logged.id)
  }

  const self = ie.email.from.toLowerCase()
  if (!AUTOMATED.test(mail.from) && !(self && self.includes(mail.from.toLowerCase()))) {
    try {
      await onInboundEmail(a, ie, mail)
    } catch (e) {
      await logEvent(admin, a.userId, provider, 'error', `Auto-reply failed: ${e instanceof Error ? e.message : 'unknown error'}`)
    }
  }
  return json({ ok: true, ticketId })
}

// ---------------------------------------------------------------- Zendesk

/** POST /api/webhooks/zendesk/<webhook key>: a Zendesk webhook (signed) asks for an immediate pull of recent changes. */
export async function zendeskWebhook(request: Request, key: string): Promise<Response> {
  const ie = readIntegrationEnv()
  const admin = adminClient(readConfig())
  const row = key.length >= 20 ? await connectionByWebhookKey({ admin }, key) : null
  if (!row) throw new ApiError(404, 'not_found', 'Unknown webhook.')
  const creds = await readCredentials<ZendeskCreds>(ie, row)
  const secret = creds?.webhook_secret || envValue(ie, 'ZENDESK_WEBHOOK_SIGNING_SECRET')
  if (!secret) throw setupRequired(['ZENDESK_WEBHOOK_SIGNING_SECRET'])
  const raw = await request.text()
  if (!(await verifyZendeskSignature(secret, raw, request.headers.get('x-zendesk-webhook-signature'), request.headers.get('x-zendesk-webhook-signature-timestamp')))) throw new ApiError(401, 'invalid_signature', 'The webhook signature could not be verified.')
  const a = { admin, userId: row.user_id }
  if ((await getSupportSettings(a)).mode === 'native') return json({ ok: true, status: 'ignored', detail: 'support mode is native only' })
  const report = await syncZendesk(a, ie)
  return json({ ok: true, report })
}
