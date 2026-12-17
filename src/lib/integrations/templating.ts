/**
 * Message templates with dynamic fields, shared by email and WhatsApp automations. `{{contact_name}}` style tokens; a token whose
 * value is missing renders as its fallback (`{{company|your company}}`) or as an empty string. Pure: no I/O.
 */
export const DYNAMIC_FIELDS = [
  { token: 'contact_name', label: 'Contact name' },
  { token: 'first_name', label: 'First name' },
  { token: 'company', label: 'Company' },
  { token: 'email', label: 'Email' },
  { token: 'phone', label: 'Phone' },
  { token: 'deal', label: 'Deal' },
  { token: 'assigned_member', label: 'Assigned member' },
  { token: 'module', label: 'Module' },
  { token: 'record_title', label: 'Record title' },
] as const

export type TemplateVars = Partial<Record<(typeof DYNAMIC_FIELDS)[number]['token'], string>> & Record<string, string | undefined>

const TOKEN = /\{\{\s*([a-zA-Z0-9_.:-]+)\s*(?:\|([^}]*))?\}\}/g

export function renderTemplate(text: string, vars: TemplateVars, opts: { html?: boolean } = {}): string {
  return text.replace(TOKEN, (_m, key: string, fallback?: string) => {
    const raw = vars[key] ?? vars[key.toLowerCase()]
    const v = raw !== undefined && raw !== '' ? raw : (fallback ?? '').trim()
    return opts.html ? escapeHtml(v) : v
  })
}

/** Tokens a template uses, in order of first use. */
export function templateTokens(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(TOKEN)) if (!out.includes(m[1])) out.push(m[1])
  return out
}

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/** Plain text to a minimal HTML body (paragraphs and line breaks), escaping everything. */
export const textToHtml = (s: string) => s.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('\n')

/** Phone to the digits WhatsApp uses as a wa_id (country code, no +, no spaces). Empty when it cannot be a phone number. */
export function normalizePhone(v: unknown): string {
  if (typeof v !== 'string' && typeof v !== 'number') return ''
  let s = String(v).trim()
  if (s.startsWith('00')) s = s.slice(2)
  const digits = s.replace(/\D/g, '')
  return digits.length >= 7 && digits.length <= 15 ? digits : ''
}

export const normalizeEmail = (v: unknown) => (typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) ? v.trim().toLowerCase() : '')
