import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizePhone } from '#/lib/integrations/templating'
import { ApiError, setupRequired } from '#/server/http'
import type { Actor } from './actor'
import type { IntegrationEnv } from './env'
import { getConnection, logEvent, markError, readCredentials, requireConnected, saveConnection, sealCredentials, type ConnectionRow } from './store'

/**
 * WhatsApp Business Platform (Cloud API) through Meta's Embedded Signup. The customer signs in with Meta in a popup, picks or
 * creates their WhatsApp Business account and number, and Meta bills them directly. Zedue only receives an authorization
 * code, exchanges it here for a business token (sealed, server-only), subscribes our app to the account's webhooks and
 * registers the number for Cloud API messaging.
 */
export const PROVIDER = 'whatsapp'

export interface WaCredentials {
  access_token: string
  pin: string
}

export interface WaConfig {
  waba_id: string
  phone_number_id: string
  display_phone_number?: string
  verified_name?: string
  quality_rating?: string
  registered?: boolean
}

export class GraphError extends Error {
  constructor(public status: number, public code: number | undefined, message: string) {
    super(message)
  }
  /** 190: the token is invalid or was revoked; the user must reconnect */
  get authFailed() { return this.code === 190 || this.status === 401 }
}

export const graphUrl = (ie: IntegrationEnv, path: string) => `https://graph.facebook.com/${ie.meta.graphVersion}/${path.replace(/^\/+/, '')}`

export async function graph<T = Record<string, any>>(ie: IntegrationEnv, token: string, method: string, path: string, body?: Record<string, unknown> | FormData, f: typeof fetch = fetch): Promise<T> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` }
  let payload: BodyInit | undefined
  if (body instanceof FormData) payload = body
  else if (body) {
    headers['content-type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const res = await f(graphUrl(ie, path), { method, headers, body: payload })
  const data = (await res.json().catch(() => ({}))) as Record<string, any>
  if (!res.ok || data.error) {
    const err = data.error ?? {}
    const detail = err.error_data?.details ? ` (${String(err.error_data.details).slice(0, 200)})` : ''
    throw new GraphError(res.status, typeof err.code === 'number' ? err.code : undefined, `${String(err.message ?? `Meta returned HTTP ${res.status}`).slice(0, 300)}${detail}`)
  }
  return data as T
}

export function missingForWhatsApp(ie: IntegrationEnv): string[] {
  return [...(ie.meta.appId ? [] : ['META_APP_ID']), ...(ie.meta.appSecret ? [] : ['META_APP_SECRET']), ...(ie.meta.configId ? [] : ['WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID'])]
}

const sixDigitPin = () => String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000))

/** Exchange the Embedded Signup code for a business integration token. */
export async function exchangeCode(ie: IntegrationEnv, code: string, f: typeof fetch = fetch): Promise<string> {
  const u = new URL(graphUrl(ie, 'oauth/access_token'))
  u.searchParams.set('client_id', ie.meta.appId)
  u.searchParams.set('client_secret', ie.meta.appSecret)
  u.searchParams.set('code', code)
  const res = await f(u.toString())
  const data = (await res.json().catch(() => ({}))) as Record<string, any>
  if (!res.ok || typeof data.access_token !== 'string') throw new ApiError(502, 'whatsapp_exchange_failed', `Meta did not accept the signup code: ${String(data.error?.message ?? `HTTP ${res.status}`).slice(0, 200)}`)
  return data.access_token
}

/** WhatsApp Business account ids this token was granted (from debug_token's granular scopes). */
export async function grantedWabas(ie: IntegrationEnv, token: string, f: typeof fetch = fetch): Promise<string[]> {
  const u = new URL(graphUrl(ie, 'debug_token'))
  u.searchParams.set('input_token', token)
  u.searchParams.set('access_token', `${ie.meta.appId}|${ie.meta.appSecret}`)
  const res = await f(u.toString())
  const data = (await res.json().catch(() => ({}))) as { data?: { granular_scopes?: { scope: string; target_ids?: string[] }[] } }
  const scopes = data.data?.granular_scopes ?? []
  return [...new Set(scopes.filter((s) => s.scope.startsWith('whatsapp_business')).flatMap((s) => s.target_ids ?? []))]
}

export interface ConnectInput {
  code: string
  wabaId?: string
  phoneNumberId?: string
}

export async function connectWhatsApp(actor: Actor, ie: IntegrationEnv, input: ConnectInput, f: typeof fetch = fetch): Promise<ConnectionRow> {
  const missing = missingForWhatsApp(ie)
  if (missing.length) throw setupRequired(missing)
  const token = await exchangeCode(ie, input.code, f)
  const granted = await grantedWabas(ie, token, f).catch(() => [] as string[])
  if (input.wabaId && granted.length && !granted.includes(input.wabaId)) throw new ApiError(403, 'forbidden', 'That WhatsApp Business account was not shared during signup. Run Connect WhatsApp again and select it.')
  const wabaId = input.wabaId || granted[0]
  if (!wabaId) throw new ApiError(422, 'whatsapp_no_account', 'Meta did not return a WhatsApp Business account. Finish every step of the signup, then try again.')

  const phones = await graph<{ data: { id: string; display_phone_number?: string; verified_name?: string; quality_rating?: string }[] }>(ie, token, 'GET', `${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating`, undefined, f)
  const phone = phones.data.find((p) => p.id === input.phoneNumberId) ?? phones.data[0]
  if (!phone) throw new ApiError(422, 'whatsapp_no_number', 'The WhatsApp Business account has no phone number yet. Add one during signup, then connect again.')

  const { data: taken } = await actor.admin.from('integration_connections').select('user_id').eq('provider', PROVIDER).eq('external_id', phone.id).neq('status', 'disconnected').neq('user_id', actor.userId).limit(1)
  if (taken?.length) throw new ApiError(409, 'whatsapp_in_use', 'This WhatsApp number is already connected to another Zedue account.')

  // receive messages and statuses for this account
  await graph(ie, token, 'POST', `${wabaId}/subscribed_apps`, undefined, f)

  const previous = await readCredentials<WaCredentials>(ie, await getConnection(actor.admin, actor.userId, PROVIDER)).catch(() => null)
  const pin = previous?.pin ?? sixDigitPin()
  let registered = true
  try {
    await graph(ie, token, 'POST', `${phone.id}/register`, { messaging_product: 'whatsapp', pin }, f)
  } catch (e) {
    registered = false
    await logEvent(actor.admin, actor.userId, PROVIDER, 'warning', `The number could not be registered for Cloud API messaging yet: ${e instanceof Error ? e.message : 'unknown error'}. Use "Test" after finishing verification in WhatsApp Manager.`)
  }

  const config: WaConfig = { waba_id: wabaId, phone_number_id: phone.id, display_phone_number: phone.display_phone_number, verified_name: phone.verified_name, quality_rating: phone.quality_rating, registered }
  const row = await saveConnection(actor.admin, actor.userId, PROVIDER, {
    status: 'connected',
    external_id: phone.id,
    account_label: [phone.verified_name, phone.display_phone_number].filter(Boolean).join(' · ') || phone.id,
    config: config as unknown as Record<string, unknown>,
    credentials_enc: await sealCredentials(ie, { access_token: token, pin } satisfies WaCredentials),
    scopes: ['whatsapp_business_management', 'whatsapp_business_messaging'],
    connected_at: new Date().toISOString(),
    disconnected_at: null,
    last_error: null,
    last_error_at: null,
  })
  await logEvent(actor.admin, actor.userId, PROVIDER, 'info', `Connected ${row.account_label}. Webhooks subscribed${registered ? ' and number registered' : ''}.`)
  return row
}

export async function loadWhatsApp(actor: Actor, ie: IntegrationEnv): Promise<{ row: ConnectionRow; cfg: WaConfig; creds: WaCredentials }> {
  const row = await requireConnected(actor.admin, actor.userId, PROVIDER, 'WhatsApp')
  const creds = await readCredentials<WaCredentials>(ie, row)
  if (!creds?.access_token) throw new ApiError(409, 'reconnect_required', 'WhatsApp needs to be reconnected.', { provider: PROVIDER })
  return { row, cfg: row.config as unknown as WaConfig, creds }
}

/** Run a Graph call for this user's WhatsApp; a revoked token flags the connection for reconnecting. */
async function withWa<T>(actor: Actor, ie: IntegrationEnv, fn: (w: { cfg: WaConfig; token: string; row: ConnectionRow }) => Promise<T>): Promise<T> {
  const { row, cfg, creds } = await loadWhatsApp(actor, ie)
  try {
    return await fn({ cfg, token: creds.access_token, row })
  } catch (e) {
    if (e instanceof GraphError) {
      if (e.authFailed) await markError(actor.admin, actor.userId, PROVIDER, `Meta rejected the access token: ${e.message}. Reconnect WhatsApp.`)
      throw new ApiError(502, 'whatsapp_error', `WhatsApp: ${e.message}`)
    }
    throw e
  }
}

// ---------------------------------------------------------------- conversations and messages

export interface ConversationRow {
  id: string
  user_id: string
  phone_number_id: string
  wa_id: string
  profile_name: string | null
  contact_ref: string | null
  contact_label: string | null
  company_ref: string | null
  last_message_at: string | null
  last_inbound_at: string | null
  last_preview: string | null
  unread: number
}

export async function ensureConversation(db: SupabaseClient, userId: string, phoneNumberId: string, waId: string, profileName?: string): Promise<ConversationRow> {
  const { data: found } = await db.from('whatsapp_conversations').select('*').eq('user_id', userId).eq('phone_number_id', phoneNumberId).eq('wa_id', waId).maybeSingle()
  if (found) {
    if (profileName && profileName !== found.profile_name) await db.from('whatsapp_conversations').update({ profile_name: profileName }).eq('id', found.id)
    return { ...(found as ConversationRow), profile_name: profileName ?? found.profile_name }
  }
  const { data, error } = await db.from('whatsapp_conversations').upsert({ user_id: userId, phone_number_id: phoneNumberId, wa_id: waId, profile_name: profileName ?? null }, { onConflict: 'user_id,phone_number_id,wa_id' }).select('*').single()
  if (error) throw new ApiError(500, 'db_error', 'Could not save the conversation.')
  return data as ConversationRow
}

export type OutgoingMessage =
  | { type: 'text'; text: string; previewUrl?: boolean }
  | { type: 'template'; name: string; language: string; bodyParams?: string[] }
  | { type: 'media'; kind: 'image' | 'video' | 'audio' | 'document'; mediaId: string; caption?: string; filename?: string; mime?: string }

export function buildMessagePayload(to: string, m: OutgoingMessage): Record<string, unknown> {
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to }
  if (m.type === 'text') return { ...base, type: 'text', text: { body: m.text, preview_url: !!m.previewUrl } }
  if (m.type === 'template') {
    const components = m.bodyParams?.length ? [{ type: 'body', parameters: m.bodyParams.map((t) => ({ type: 'text', text: t || '-' })) }] : undefined
    return { ...base, type: 'template', template: { name: m.name, language: { code: m.language }, ...(components ? { components } : {}) } }
  }
  const media: Record<string, unknown> = { id: m.mediaId }
  if (m.caption && m.kind !== 'audio') media.caption = m.caption
  if (m.filename && m.kind === 'document') media.filename = m.filename
  return { ...base, type: m.kind, [m.kind]: media }
}

const previewOf = (m: OutgoingMessage) => (m.type === 'text' ? m.text : m.type === 'template' ? `Template: ${m.name}` : m.caption || `[${m.kind}]`)

export interface SendMeta {
  source?: string
  ruleId?: string | null
  recordRef?: string | null
  contactRef?: string | null
  contactLabel?: string | null
}

export async function sendWhatsApp(actor: Actor, ie: IntegrationEnv, toRaw: string, m: OutgoingMessage, meta: SendMeta = {}, f: typeof fetch = fetch) {
  const to = normalizePhone(toRaw)
  if (!to) throw new ApiError(400, 'bad_phone', 'Enter the phone number with its country code, e.g. +44 7700 900123.')
  return withWa(actor, ie, async ({ cfg, token }) => {
    const conv = await ensureConversation(actor.admin, actor.userId, cfg.phone_number_id, to)
    if (meta.contactRef && !conv.contact_ref) await actor.admin.from('whatsapp_conversations').update({ contact_ref: meta.contactRef, contact_label: meta.contactLabel ?? null }).eq('id', conv.id)
    const row = {
      user_id: actor.userId,
      conversation_id: conv.id,
      direction: 'out',
      type: m.type === 'media' ? m.kind : m.type,
      body: m.type === 'text' ? m.text : m.type === 'media' ? (m.caption ?? null) : (m.bodyParams ?? []).join(' | ') || null,
      media_id: m.type === 'media' ? m.mediaId : null,
      media_mime: m.type === 'media' ? (m.mime ?? null) : null,
      media_name: m.type === 'media' ? (m.filename ?? null) : null,
      template_name: m.type === 'template' ? m.name : null,
      source: meta.source ?? 'manual',
      rule_id: meta.ruleId ?? null,
      record_ref: meta.recordRef ?? null,
    }
    try {
      const res = await graph<{ messages?: { id: string }[] }>(ie, token, 'POST', `${cfg.phone_number_id}/messages`, buildMessagePayload(to, m), f)
      const wamid = res.messages?.[0]?.id ?? null
      const { data } = await actor.admin.from('whatsapp_messages').insert({ ...row, wa_message_id: wamid, status: 'sent', status_updated_at: new Date().toISOString() }).select('*').single()
      await actor.admin.from('whatsapp_conversations').update({ last_message_at: new Date().toISOString(), last_preview: previewOf(m).slice(0, 160) }).eq('id', conv.id)
      return { message: data, conversationId: conv.id }
    } catch (e) {
      if (e instanceof GraphError) await actor.admin.from('whatsapp_messages').insert({ ...row, status: 'failed', error: e.message.slice(0, 500) })
      throw e
    }
  })
}

const MEDIA_MAX = 16 * 1024 * 1024

export async function uploadMedia(actor: Actor, ie: IntegrationEnv, file: File, f: typeof fetch = fetch): Promise<{ id: string; kind: 'image' | 'video' | 'audio' | 'document'; mime: string; name: string }> {
  if (file.size > MEDIA_MAX) throw new ApiError(413, 'file_too_large', 'WhatsApp media must be 16 MB or smaller.')
  const mime = file.type || 'application/octet-stream'
  const kind = mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'document'
  return withWa(actor, ie, async ({ cfg, token }) => {
    const form = new FormData()
    form.set('messaging_product', 'whatsapp')
    form.set('type', mime)
    form.set('file', file, file.name || 'file')
    const res = await graph<{ id: string }>(ie, token, 'POST', `${cfg.phone_number_id}/media`, form, f)
    return { id: res.id, kind, mime, name: file.name || 'file' }
  })
}

/** Stream a media file of one of this user's messages (inbound or outbound) from Meta. */
export async function downloadMedia(actor: Actor, ie: IntegrationEnv, mediaId: string, f: typeof fetch = fetch): Promise<Response> {
  const { data: own } = await actor.admin.from('whatsapp_messages').select('id, media_name').eq('user_id', actor.userId).eq('media_id', mediaId).limit(1)
  if (!own?.length) throw new ApiError(404, 'not_found', 'That media file was not found.')
  return withWa(actor, ie, async ({ token }) => {
    const meta = await graph<{ url: string; mime_type?: string }>(ie, token, 'GET', mediaId, undefined, f)
    const res = await f(meta.url, { headers: { authorization: `Bearer ${token}` } })
    if (!res.ok || !res.body) throw new ApiError(502, 'whatsapp_error', 'Meta did not return the media file. It may have expired (media is kept for 30 days).')
    const name = String(own[0].media_name ?? 'whatsapp-media').replace(/["\r\n]/g, '')
    return new Response(res.body, { headers: { 'content-type': meta.mime_type ?? 'application/octet-stream', 'content-disposition': `inline; filename="${name}"`, 'cache-control': 'private, no-store' } })
  })
}

export interface WaTemplate {
  id?: string
  name: string
  status: string
  category: string
  language: string
  components?: { type: string; text?: string; format?: string }[]
}

export async function listTemplates(actor: Actor, ie: IntegrationEnv, f: typeof fetch = fetch): Promise<WaTemplate[]> {
  return withWa(actor, ie, async ({ cfg, token }) => {
    const res = await graph<{ data: WaTemplate[] }>(ie, token, 'GET', `${cfg.waba_id}/message_templates?fields=id,name,status,category,language,components&limit=200`, undefined, f)
    return res.data
  })
}

export async function createTemplate(actor: Actor, ie: IntegrationEnv, t: { name: string; language: string; category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION'; body: string; examples?: string[] }, f: typeof fetch = fetch) {
  return withWa(actor, ie, async ({ cfg, token }) => {
    const body: Record<string, unknown> = { type: 'BODY', text: t.body }
    if (t.examples?.length) body.example = { body_text: [t.examples] }
    return graph(ie, token, 'POST', `${cfg.waba_id}/message_templates`, { name: t.name, language: t.language, category: t.category, components: [body] }, f)
  })
}

export async function markRead(actor: Actor, ie: IntegrationEnv, wamid: string, f: typeof fetch = fetch) {
  return withWa(actor, ie, ({ cfg, token }) => graph(ie, token, 'POST', `${cfg.phone_number_id}/messages`, { messaging_product: 'whatsapp', status: 'read', message_id: wamid }, f))
}

export async function testWhatsApp(actor: Actor, ie: IntegrationEnv, f: typeof fetch = fetch) {
  return withWa(actor, ie, async ({ cfg, token }) => {
    const p = await graph<{ display_phone_number?: string; verified_name?: string; quality_rating?: string }>(ie, token, 'GET', `${cfg.phone_number_id}?fields=display_phone_number,verified_name,quality_rating`, undefined, f)
    let registered = cfg.registered
    if (!registered) {
      const creds = (await loadWhatsApp(actor, ie)).creds
      registered = await graph(ie, token, 'POST', `${cfg.phone_number_id}/register`, { messaging_product: 'whatsapp', pin: creds.pin }, f).then(() => true, () => false)
    }
    await actor.admin.from('integration_connections').update({ config: { ...cfg, ...p, registered }, status: 'connected', last_error: null, last_error_at: null }).eq('user_id', actor.userId).eq('provider', PROVIDER)
    return { accountLabel: [p.verified_name, p.display_phone_number].filter(Boolean).join(' · '), detail: `Quality rating: ${p.quality_rating ?? 'unknown'}${registered ? '' : '. The number is not registered for Cloud API messaging yet.'}` }
  })
}

export async function unsubscribeWaba(ie: IntegrationEnv, row: ConnectionRow, creds: WaCredentials | null, f: typeof fetch = fetch) {
  const cfg = row.config as unknown as WaConfig
  if (!creds?.access_token || !cfg?.waba_id) return
  await graph(ie, creds.access_token, 'DELETE', `${cfg.waba_id}/subscribed_apps`, undefined, f)
}

// ---------------------------------------------------------------- webhook

const STATUS_RANK: Record<string, number> = { pending: 0, sent: 1, delivered: 2, read: 3, failed: 4 }

/** Whether a delivery status may replace the stored one (statuses arrive out of order; failed always wins). */
export const statusAdvances = (from: string, to: string) => to === 'failed' || (STATUS_RANK[to] ?? -1) > (STATUS_RANK[from] ?? -1)

export interface InboundMessage {
  wamid: string
  from: string
  profileName?: string
  at: string
  type: string
  body: string | null
  mediaId: string | null
  mediaMime: string | null
  mediaName: string | null
}

/** One webhook message object -> what we store. Unknown types are kept with a readable placeholder. */
export function parseInbound(msg: Record<string, any>, profileName?: string): InboundMessage {
  const type = String(msg.type ?? 'unknown')
  const media = ['image', 'video', 'audio', 'document', 'sticker'].includes(type) ? msg[type] ?? {} : null
  let body: string | null = null
  if (type === 'text') body = msg.text?.body ?? ''
  else if (media) body = media.caption ?? null
  else if (type === 'button') body = msg.button?.text ?? null
  else if (type === 'interactive') body = msg.interactive?.button_reply?.title ?? msg.interactive?.list_reply?.title ?? null
  else if (type === 'reaction') body = msg.reaction?.emoji ? `Reacted ${msg.reaction.emoji}` : 'Removed a reaction'
  else if (type === 'location') body = [msg.location?.name, msg.location?.address, msg.location ? `${msg.location.latitude},${msg.location.longitude}` : ''].filter(Boolean).join(' · ')
  else if (type === 'contacts') body = (msg.contacts ?? []).map((c: any) => c.name?.formatted_name).filter(Boolean).join(', ') || 'Shared a contact'
  else body = `[${type} message]`
  const ts = Number(msg.timestamp)
  return {
    wamid: String(msg.id),
    from: String(msg.from),
    profileName,
    at: Number.isFinite(ts) ? new Date(ts * 1000).toISOString() : new Date().toISOString(),
    type,
    body,
    mediaId: media?.id ?? null,
    mediaMime: media?.mime_type ?? null,
    mediaName: media?.filename ?? null,
  }
}

export interface WebhookOutcome {
  inbound: { userId: string; conversation: ConversationRow; message: InboundMessage }[]
  statuses: number
  ignored: number
}

/** Store everything one verified webhook delivery contains. Idempotent: a redelivered message id is skipped. */
export async function processWebhook(db: SupabaseClient, payload: any): Promise<WebhookOutcome> {
  const out: WebhookOutcome = { inbound: [], statuses: 0, ignored: 0 }
  if (payload?.object !== 'whatsapp_business_account') return out
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {}
      if (change.field === 'message_template_status_update') {
        const { data: rows } = await db.from('integration_connections').select('user_id, config').eq('provider', PROVIDER).neq('status', 'disconnected')
        for (const r of rows ?? []) if ((r.config as WaConfig)?.waba_id === String(entry.id)) await logEvent(db, r.user_id, PROVIDER, value.event === 'REJECTED' ? 'warning' : 'info', `Template "${value.message_template_name}" (${value.message_template_language}) is now ${value.event}${value.reason && value.reason !== 'NONE' ? `: ${value.reason}` : ''}.`)
        continue
      }
      if (change.field !== 'messages') {
        out.ignored++
        continue
      }
      const pnid = String(value.metadata?.phone_number_id ?? '')
      const { data: conns } = await db.from('integration_connections').select('user_id').eq('provider', PROVIDER).eq('external_id', pnid).neq('status', 'disconnected')
      if (!conns?.length) {
        out.ignored++
        continue
      }
      const names = new Map<string, string>((value.contacts ?? []).map((c: any) => [String(c.wa_id), String(c.profile?.name ?? '')]))
      for (const { user_id: userId } of conns) {
        for (const raw of value.messages ?? []) {
          const m = parseInbound(raw, names.get(String(raw.from)) || undefined)
          const conv = await ensureConversation(db, userId, pnid, m.from, m.profileName)
          const { error } = await db.from('whatsapp_messages').insert({ user_id: userId, conversation_id: conv.id, direction: 'in', wa_message_id: m.wamid, type: m.type, body: m.body, media_id: m.mediaId, media_mime: m.mediaMime, media_name: m.mediaName, status: 'received', source: 'inbound', payload: raw, created_at: m.at })
          if (error) continue // duplicate delivery
          await db.from('whatsapp_conversations').update({ last_message_at: m.at, last_inbound_at: m.at, last_preview: (m.body ?? `[${m.type}]`).slice(0, 160), unread: (conv.unread ?? 0) + 1 }).eq('id', conv.id)
          out.inbound.push({ userId, conversation: conv, message: m })
        }
        for (const s of value.statuses ?? []) {
          const { data: msg } = await db.from('whatsapp_messages').select('id, status').eq('user_id', userId).eq('wa_message_id', String(s.id)).maybeSingle()
          if (!msg || !statusAdvances(msg.status, s.status)) continue
          const err = s.errors?.[0]
          await db.from('whatsapp_messages').update({ status: s.status, error: err ? `${err.title ?? err.message ?? 'Failed'}${err.error_data?.details ? `: ${err.error_data.details}` : ''}`.slice(0, 500) : null, status_updated_at: new Date().toISOString() }).eq('id', msg.id)
          out.statuses++
        }
      }
    }
  }
  return out
}
