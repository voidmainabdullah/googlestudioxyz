import { textToHtml } from '#/lib/integrations/templating'
import { ApiError, setupRequired } from '#/server/http'
import type { Actor } from './actor'
import { verifyMailgunSignature } from './crypto'
import { envValue, type IntegrationEnv } from './env'
import { listConnections, logEvent, markError } from './store'

/**
 * Email provider abstraction. The provider account belongs to the operator (keys in server env); each user enables one provider
 * on the Integrations page and gets a private inbound URL. Every send is logged in email_messages.
 */
export const EMAIL_PROVIDERS = ['resend', 'sendgrid', 'postmark', 'mailgun'] as const
export type EmailProviderId = (typeof EMAIL_PROVIDERS)[number]
export const isEmailProvider = (v: string): v is EmailProviderId => (EMAIL_PROVIDERS as readonly string[]).includes(v)

export interface OutgoingEmail {
  to: string
  subject: string
  text: string
  html?: string
  replyTo?: string
}

export interface InboundEmail {
  from: string
  fromName?: string
  to: string
  subject: string
  text: string
  html?: string
  messageId?: string
}

interface Provider {
  required: string[]
  send(ie: IntegrationEnv, m: OutgoingEmail, f: typeof fetch): Promise<{ id?: string }>
  test(ie: IntegrationEnv, f: typeof fetch): Promise<string>
  parseInbound(request: Request, ie: IntegrationEnv): Promise<InboundEmail>
}

/** "Acme Support <help@acme.com>" -> { email, name } */
export function parseAddress(v: string): { email: string; name?: string } {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(v)
  if (m) return { email: m[2].trim(), name: m[1].trim() || undefined }
  return { email: v.trim() }
}

const providerError = async (name: string, res: Response) => {
  const body = await res.text().catch(() => '')
  let detail = body.slice(0, 200)
  try {
    const j = JSON.parse(body)
    detail = String(j.message ?? j.Message ?? j.errors?.[0]?.message ?? j.error ?? detail)
  } catch {
    /* plain text */
  }
  return new ApiError(502, 'email_failed', `${name} did not send the email (HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}).`)
}

const formString = (f: FormData, k: string) => {
  const v = f.get(k)
  return typeof v === 'string' ? v : ''
}

/** Generic JSON inbound body: { from, to, subject, text, html } or the same inside `data` (Resend-style envelopes). */
async function jsonInbound(request: Request): Promise<InboundEmail> {
  const j = (await request.json().catch(() => null)) as Record<string, any> | null
  const d = j?.data && typeof j.data === 'object' ? j.data : j
  if (!d) throw new ApiError(400, 'bad_request', 'The inbound email body was not JSON.')
  const from = parseAddress(String(Array.isArray(d.from) ? d.from[0] : (d.from ?? '')))
  return { from: from.email, fromName: from.name, to: String(Array.isArray(d.to) ? d.to.join(', ') : (d.to ?? '')), subject: String(d.subject ?? ''), text: String(d.text ?? ''), html: d.html ? String(d.html) : undefined, messageId: d.message_id ?? d.email_id ?? undefined }
}

const PROVIDERS: Record<EmailProviderId, Provider> = {
  resend: {
    required: ['RESEND_API_KEY', 'EMAIL_FROM'],
    async send(ie, m, f) {
      const res = await f('https://api.resend.com/emails', { method: 'POST', headers: { authorization: `Bearer ${envValue(ie, 'RESEND_API_KEY')}`, 'content-type': 'application/json' }, body: JSON.stringify({ from: ie.email.from, to: [m.to], subject: m.subject, text: m.text, html: m.html, reply_to: m.replyTo || ie.email.replyTo || undefined }) })
      if (!res.ok) throw await providerError('Resend', res)
      return { id: ((await res.json().catch(() => ({}))) as { id?: string }).id }
    },
    async test(ie, f) {
      const res = await f('https://api.resend.com/domains', { headers: { authorization: `Bearer ${envValue(ie, 'RESEND_API_KEY')}` } })
      if (res.ok) return 'API key accepted.'
      const j = (await res.json().catch(() => ({}))) as { name?: string }
      if (res.status === 401 && j.name === 'restricted_api_key') return 'Sending-only API key accepted.'
      throw await providerError('Resend', res)
    },
    parseInbound: (request) => jsonInbound(request),
  },
  sendgrid: {
    required: ['SENDGRID_API_KEY', 'EMAIL_FROM'],
    async send(ie, m, f) {
      const from = parseAddress(ie.email.from)
      const reply = m.replyTo || ie.email.replyTo
      const res = await f('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: { authorization: `Bearer ${envValue(ie, 'SENDGRID_API_KEY')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ personalizations: [{ to: [{ email: m.to }] }], from, ...(reply ? { reply_to: parseAddress(reply) } : {}), subject: m.subject, content: [{ type: 'text/plain', value: m.text }, { type: 'text/html', value: m.html ?? textToHtml(m.text) }] }),
      })
      if (!res.ok) throw await providerError('SendGrid', res)
      return { id: res.headers.get('x-message-id') ?? undefined }
    },
    async test(ie, f) {
      const res = await f('https://api.sendgrid.com/v3/scopes', { headers: { authorization: `Bearer ${envValue(ie, 'SENDGRID_API_KEY')}` } })
      if (!res.ok) throw await providerError('SendGrid', res)
      const j = (await res.json().catch(() => ({}))) as { scopes?: string[] }
      if (j.scopes && !j.scopes.includes('mail.send')) throw new ApiError(502, 'email_failed', 'The SendGrid API key cannot send mail (missing the mail.send permission).')
      return 'API key accepted.'
    },
    async parseInbound(request) {
      const f = await request.formData()
      const from = parseAddress(formString(f, 'from'))
      return { from: from.email, fromName: from.name, to: formString(f, 'to'), subject: formString(f, 'subject'), text: formString(f, 'text'), html: formString(f, 'html') || undefined }
    },
  },
  postmark: {
    required: ['POSTMARK_SERVER_TOKEN', 'EMAIL_FROM'],
    async send(ie, m, f) {
      const res = await f('https://api.postmarkapp.com/email', { method: 'POST', headers: { 'x-postmark-server-token': envValue(ie, 'POSTMARK_SERVER_TOKEN'), 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ From: ie.email.from, To: m.to, Subject: m.subject, TextBody: m.text, HtmlBody: m.html ?? textToHtml(m.text), ReplyTo: m.replyTo || ie.email.replyTo || undefined, MessageStream: 'outbound' }) })
      if (!res.ok) throw await providerError('Postmark', res)
      return { id: ((await res.json().catch(() => ({}))) as { MessageID?: string }).MessageID }
    },
    async test(ie, f) {
      const res = await f('https://api.postmarkapp.com/server', { headers: { 'x-postmark-server-token': envValue(ie, 'POSTMARK_SERVER_TOKEN'), accept: 'application/json' } })
      if (!res.ok) throw await providerError('Postmark', res)
      return 'Server token accepted.'
    },
    async parseInbound(request) {
      const j = (await request.json().catch(() => null)) as Record<string, any> | null
      if (!j) throw new ApiError(400, 'bad_request', 'The inbound email body was not JSON.')
      return { from: String(j.FromFull?.Email ?? parseAddress(String(j.From ?? '')).email), fromName: j.FromFull?.Name || undefined, to: String(j.To ?? ''), subject: String(j.Subject ?? ''), text: String(j.TextBody ?? j.StrippedTextReply ?? ''), html: j.HtmlBody ? String(j.HtmlBody) : undefined, messageId: j.MessageID }
    },
  },
  mailgun: {
    required: ['MAILGUN_API_KEY', 'MAILGUN_DOMAIN', 'EMAIL_FROM'],
    async send(ie, m, f) {
      const form = new URLSearchParams({ from: ie.email.from, to: m.to, subject: m.subject, text: m.text, html: m.html ?? textToHtml(m.text) })
      const reply = m.replyTo || ie.email.replyTo
      if (reply) form.set('h:Reply-To', reply)
      const res = await f(`${mailgunBase(ie)}/v3/${encodeURIComponent(envValue(ie, 'MAILGUN_DOMAIN'))}/messages`, { method: 'POST', headers: { authorization: `Basic ${btoa(`api:${envValue(ie, 'MAILGUN_API_KEY')}`)}` }, body: form })
      if (!res.ok) throw await providerError('Mailgun', res)
      return { id: ((await res.json().catch(() => ({}))) as { id?: string }).id }
    },
    async test(ie, f) {
      const res = await f(`${mailgunBase(ie)}/v3/domains/${encodeURIComponent(envValue(ie, 'MAILGUN_DOMAIN'))}`, { headers: { authorization: `Basic ${btoa(`api:${envValue(ie, 'MAILGUN_API_KEY')}`)}` } })
      if (!res.ok) throw await providerError('Mailgun', res)
      return 'API key and domain accepted.'
    },
    async parseInbound(request, ie) {
      const f = await request.formData()
      const key = envValue(ie, 'MAILGUN_WEBHOOK_SIGNING_KEY')
      if (key && !(await verifyMailgunSignature(key, formString(f, 'timestamp'), formString(f, 'token'), formString(f, 'signature')))) throw new ApiError(401, 'invalid_signature', 'The Mailgun signature could not be verified.')
      const from = parseAddress(formString(f, 'from') || formString(f, 'sender'))
      return { from: from.email, fromName: from.name, to: formString(f, 'recipient'), subject: formString(f, 'subject'), text: formString(f, 'stripped-text') || formString(f, 'body-plain'), html: formString(f, 'body-html') || undefined, messageId: formString(f, 'Message-Id') || undefined }
    },
  },
}

const mailgunBase = (ie: IntegrationEnv) => (envValue(ie, 'MAILGUN_REGION').toLowerCase() === 'eu' ? 'https://api.eu.mailgun.net' : 'https://api.mailgun.net')

export const emailProvider = (id: EmailProviderId) => PROVIDERS[id]

export function missingForEmail(id: EmailProviderId, ie: IntegrationEnv) {
  return PROVIDERS[id].required.filter((n) => !envValue(ie, n))
}

export async function testEmailProvider(id: EmailProviderId, ie: IntegrationEnv, f: typeof fetch = fetch) {
  const missing = missingForEmail(id, ie)
  if (missing.length) throw setupRequired(missing)
  return PROVIDERS[id].test(ie, f)
}

/** The email provider this user enabled (first connected one), or a 409 telling them to enable one. */
export async function activeEmailProvider(actor: Actor): Promise<EmailProviderId> {
  const rows = await listConnections(actor.admin, actor.userId)
  const row = rows.find((r) => isEmailProvider(r.provider) && r.status === 'connected') ?? rows.find((r) => isEmailProvider(r.provider) && r.status === 'error')
  if (!row) throw new ApiError(409, 'not_connected', 'No email provider is connected. Enable one under Integrations > Email providers.', { provider: 'email' })
  return row.provider as EmailProviderId
}

export interface EmailMeta {
  source?: string
  ruleId?: string | null
  recordRef?: string | null
  moduleRef?: string | null
  contactRef?: string | null
  ticketId?: string | null
}

export async function sendEmail(actor: Actor, ie: IntegrationEnv, m: OutgoingEmail, meta: EmailMeta = {}, f: typeof fetch = fetch) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m.to)) throw new ApiError(400, 'bad_email', 'That email address does not look right.')
  const provider = await activeEmailProvider(actor)
  const missing = missingForEmail(provider, ie)
  if (missing.length) throw setupRequired(missing)
  const base = { user_id: actor.userId, direction: 'out', provider, from_address: ie.email.from, to_address: m.to, subject: m.subject.slice(0, 500), body_text: m.text.slice(0, 50_000), body_html: m.html?.slice(0, 100_000) ?? null, source: meta.source ?? 'manual', rule_id: meta.ruleId ?? null, record_ref: meta.recordRef ?? null, module_ref: meta.moduleRef ?? null, contact_ref: meta.contactRef ?? null, ticket_id: meta.ticketId ?? null }
  try {
    const r = await PROVIDERS[provider].send(ie, m, f)
    const { data } = await actor.admin.from('email_messages').insert({ ...base, status: 'sent', provider_message_id: r.id ?? null }).select('id').single()
    return { id: (data?.id as string | undefined) ?? null, provider }
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Sending failed.'
    await actor.admin.from('email_messages').insert({ ...base, status: 'failed', error: msg.slice(0, 500) })
    if (e instanceof ApiError && /HTTP 40[13]/.test(e.message)) await markError(actor.admin, actor.userId, provider, msg)
    else await logEvent(actor.admin, actor.userId, provider, 'error', msg)
    throw e
  }
}
