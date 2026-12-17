import { readServerEnv, type ServerEnv } from '#/genius/server/env'

/**
 * Transactional email behind one interface. The provider is picked from whichever key is set (EMAIL_PROVIDER forces one when
 * several are). Nothing is ever pretended: with no provider, `mailer()` returns null and callers report "setup required".
 */
export interface MailAddress { email: string; name?: string }
export interface MailAttachment { filename: string; content: string; contentType: string }
export interface MailMessage {
  to: MailAddress[]
  subject: string
  text: string
  html?: string
  replyTo?: MailAddress
  attachments?: MailAttachment[]
}
export interface Mailer {
  id: 'resend' | 'sendgrid' | 'postmark'
  send(msg: MailMessage): Promise<{ id: string }>
}

export const EMAIL_ENV_HINT = ['EMAIL_FROM', 'RESEND_API_KEY (or SENDGRID_API_KEY / POSTMARK_SERVER_TOKEN)']

const clean = (v: string | undefined) => (v ?? '').trim()

function base64(s: string): string {
  const bytes = new TextEncoder().encode(s)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

const fmt = (a: MailAddress) => (a.name ? `"${a.name.replace(/["\r\n]/g, '')}" <${a.email}>` : a.email)

async function post(url: string, headers: Record<string, string>, body: unknown, f: typeof fetch): Promise<Response> {
  const res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300)
    throw new Error(`Email provider answered ${res.status}${detail ? `: ${detail}` : ''}`)
  }
  return res
}

export function mailStatus(env: ServerEnv = readServerEnv()): { configured: boolean; provider: string; missing: string[] } {
  const m = mailer(env)
  if (m) return { configured: true, provider: m.id, missing: [] }
  const missing: string[] = []
  if (!clean(env.EMAIL_FROM)) missing.push('EMAIL_FROM')
  if (!clean(env.RESEND_API_KEY) && !clean(env.SENDGRID_API_KEY) && !clean(env.POSTMARK_SERVER_TOKEN)) missing.push('RESEND_API_KEY (or SENDGRID_API_KEY / POSTMARK_SERVER_TOKEN)')
  return { configured: false, provider: '', missing }
}

/** The configured mailer, read from the environment NOW (per request). */
export function mailer(env: ServerEnv = readServerEnv(), f: typeof fetch = fetch): Mailer | null {
  const from = clean(env.EMAIL_FROM)
  if (!from) return null
  const forced = clean(env.EMAIL_PROVIDER).toLowerCase()
  const keys = { resend: clean(env.RESEND_API_KEY), sendgrid: clean(env.SENDGRID_API_KEY), postmark: clean(env.POSTMARK_SERVER_TOKEN) }
  const pick = (forced === 'resend' || forced === 'sendgrid' || forced === 'postmark') && keys[forced] ? forced : keys.resend ? 'resend' : keys.sendgrid ? 'sendgrid' : keys.postmark ? 'postmark' : null
  if (!pick) return null
  const key = keys[pick]
  if (pick === 'resend') {
    return {
      id: 'resend',
      async send(m) {
        const res = await post('https://api.resend.com/emails', { authorization: `Bearer ${key}` }, {
          from, to: m.to.map(fmt), subject: m.subject, text: m.text, html: m.html, reply_to: m.replyTo ? fmt(m.replyTo) : undefined,
          attachments: m.attachments?.map((a) => ({ filename: a.filename, content: base64(a.content), content_type: a.contentType })),
        }, f)
        const j = (await res.json().catch(() => ({}))) as { id?: string }
        return { id: j.id ?? '' }
      },
    }
  }
  if (pick === 'sendgrid') {
    const parsed = /^(.*)<(.+)>$/.exec(from)
    const fromObj = parsed ? { email: parsed[2]!.trim(), name: parsed[1]!.trim().replace(/^"|"$/g, '') || undefined } : { email: from }
    return {
      id: 'sendgrid',
      async send(m) {
        const content = [{ type: 'text/plain', value: m.text }, ...(m.html ? [{ type: 'text/html', value: m.html }] : [])]
        const res = await post('https://api.sendgrid.com/v3/mail/send', { authorization: `Bearer ${key}` }, {
          personalizations: [{ to: m.to }], from: fromObj, subject: m.subject, content, reply_to: m.replyTo,
          attachments: m.attachments?.map((a) => ({ filename: a.filename, content: base64(a.content), type: a.contentType, disposition: 'attachment' })),
        }, f)
        return { id: res.headers.get('x-message-id') ?? '' }
      },
    }
  }
  return {
    id: 'postmark',
    async send(m) {
      const res = await post('https://api.postmarkapp.com/email', { 'x-postmark-server-token': key, accept: 'application/json' }, {
        From: from, To: m.to.map(fmt).join(', '), Subject: m.subject, TextBody: m.text, HtmlBody: m.html, ReplyTo: m.replyTo ? fmt(m.replyTo) : undefined,
        Attachments: m.attachments?.map((a) => ({ Name: a.filename, Content: base64(a.content), ContentType: a.contentType })),
      }, f)
      const j = (await res.json().catch(() => ({}))) as { MessageID?: string }
      return { id: j.MessageID ?? '' }
    },
  }
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** Plain, readable HTML from a list of paragraphs and labelled rows; links stay clickable. */
export function simpleHtml(title: string, rows: [string, string][], paragraphs: string[], links: { label: string; url: string }[] = []): string {
  const r = rows.map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#666">${escapeHtml(k)}</td><td style="padding:4px 0">${/^https?:\/\//.test(v) ? `<a href="${escapeHtml(v)}">${escapeHtml(v)}</a>` : escapeHtml(v)}</td></tr>`).join('')
  const p = paragraphs.map((x) => `<p style="margin:12px 0">${escapeHtml(x)}</p>`).join('')
  const l = links.map((x) => `<a href="${escapeHtml(x.url)}" style="display:inline-block;margin:8px 8px 0 0;padding:8px 14px;border-radius:8px;background:#111;color:#fff;text-decoration:none">${escapeHtml(x.label)}</a>`).join('')
  return `<!doctype html><html><body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:14px;color:#111;max-width:560px;margin:0 auto;padding:24px"><h2 style="font-size:18px;margin:0 0 12px">${escapeHtml(title)}</h2>${p}<table style="border-collapse:collapse;margin:12px 0">${r}</table>${l}</body></html>`
}
