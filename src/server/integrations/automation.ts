import { z } from 'zod'
import { renderTemplate, textToHtml, type TemplateVars } from '#/lib/integrations/templating'
import { ApiError } from '#/server/http'
import type { Actor } from './actor'
import { sendEmail, type InboundEmail } from './email'
import type { IntegrationEnv } from './env'
import { getConnection } from './store'
import { sendWhatsApp, type ConversationRow, type InboundMessage } from './whatsapp'

/**
 * Email and WhatsApp automations. They are configured independently: each rule has one channel, and WhatsApp rules only run
 * while WhatsApp is connected. Each (rule, record or sender) pair runs at most once; the unique dedupe key in automation_runs
 * makes a repeated event a no-op, so a page reload or a webhook retry never sends twice.
 */
export type Channel = 'email' | 'whatsapp'
export type Trigger = 'record.created' | 'form.submitted' | 'email.inbound' | 'whatsapp.inbound'

export const TemplateInput = z.object({
  id: z.string().uuid().optional(),
  channel: z.enum(['email', 'whatsapp']),
  moduleRef: z.string().max(80).nullable().optional(),
  name: z.string().trim().min(1).max(120),
  subject: z.string().max(300).nullable().optional(),
  body: z.string().max(20_000).default(''),
  waTemplateName: z.string().max(512).regex(/^[a-z0-9_]*$/, 'WhatsApp template names are lowercase letters, digits and underscores').nullable().optional(),
  waLanguage: z.string().max(15).nullable().optional(),
  waParams: z.array(z.string().max(60)).max(20).optional(),
})

export const RuleInput = z.object({
  id: z.string().uuid().optional(),
  channel: z.enum(['email', 'whatsapp']),
  name: z.string().trim().min(1).max(120),
  trigger: z.enum(['record.created', 'form.submitted', 'email.inbound', 'whatsapp.inbound']),
  moduleRef: z.string().max(80).nullable().optional(),
  formRef: z.string().max(80).nullable().optional(),
  templateId: z.string().uuid().nullable(),
  recipientField: z.string().max(80).nullable().optional(),
  conditions: z.record(z.string(), z.unknown()).default({}),
  enabled: z.boolean().default(true),
})

const dbFail = (what: string, e: { message: string } | null) => {
  if (e) {
    console.error(`[automation] ${what}:`, e.message)
    throw new ApiError(500, 'db_error', 'The automation settings could not be saved. Please try again.')
  }
}

export async function listTemplates(a: Actor, channel?: Channel) {
  let q = a.admin.from('message_templates').select('*').eq('user_id', a.userId)
  if (channel) q = q.eq('channel', channel)
  const { data, error } = await q.order('name')
  dbFail('templates', error)
  return data ?? []
}

export async function saveTemplate(a: Actor, t: z.infer<typeof TemplateInput>) {
  if (t.channel === 'email' && !(t.subject ?? '').trim()) throw new ApiError(400, 'validation_failed', 'Give the email template a subject.')
  if (t.channel === 'whatsapp' && !t.waTemplateName && !t.body.trim()) throw new ApiError(400, 'validation_failed', 'Write a message or choose an approved WhatsApp template.')
  const row = { user_id: a.userId, channel: t.channel, module_ref: t.moduleRef ?? null, name: t.name, subject: t.subject ?? null, body: t.body, wa_template_name: t.waTemplateName || null, wa_language: t.waLanguage || null, wa_params: t.waParams ?? [] }
  const res = t.id ? await a.admin.from('message_templates').update(row).eq('id', t.id).eq('user_id', a.userId).select('*').single() : await a.admin.from('message_templates').insert(row).select('*').single()
  dbFail('save template', res.error)
  return res.data
}

export async function deleteTemplate(a: Actor, id: string) {
  const { error } = await a.admin.from('message_templates').delete().eq('id', id).eq('user_id', a.userId)
  dbFail('delete template', error)
}

export async function listRules(a: Actor) {
  const { data, error } = await a.admin.from('automation_rules').select('*').eq('user_id', a.userId).order('created_at')
  dbFail('rules', error)
  return data ?? []
}

export async function saveRule(a: Actor, r: z.infer<typeof RuleInput>) {
  if ((r.trigger === 'record.created' || r.trigger === 'form.submitted') && !r.moduleRef && !r.formRef) throw new ApiError(400, 'validation_failed', 'Choose the module (or form) this automation runs for.')
  if (r.channel === 'email' && r.trigger === 'whatsapp.inbound') throw new ApiError(400, 'validation_failed', 'An email automation cannot run on WhatsApp messages.')
  if (r.channel === 'whatsapp' && r.trigger === 'email.inbound') throw new ApiError(400, 'validation_failed', 'A WhatsApp automation cannot run on inbound email.')
  if (r.templateId) {
    const { data: t } = await a.admin.from('message_templates').select('channel').eq('id', r.templateId).eq('user_id', a.userId).maybeSingle()
    if (!t || t.channel !== r.channel) throw new ApiError(400, 'validation_failed', `Choose a ${r.channel === 'email' ? 'email' : 'WhatsApp'} template.`)
  }
  const row = { user_id: a.userId, channel: r.channel, name: r.name, trigger: r.trigger, module_ref: r.moduleRef ?? null, form_ref: r.formRef ?? null, template_id: r.templateId, recipient_field: r.recipientField ?? null, conditions: r.conditions, enabled: r.enabled }
  const res = r.id ? await a.admin.from('automation_rules').update(row).eq('id', r.id).eq('user_id', a.userId).select('*').single() : await a.admin.from('automation_rules').insert(row).select('*').single()
  dbFail('save rule', res.error)
  return res.data
}

export async function deleteRule(a: Actor, id: string) {
  const { error } = await a.admin.from('automation_rules').delete().eq('id', id).eq('user_id', a.userId)
  dbFail('delete rule', error)
}

export async function listRuns(a: Actor, limit = 200) {
  const { data, error } = await a.admin.from('automation_runs').select('*').eq('user_id', a.userId).order('created_at', { ascending: false }).limit(limit)
  dbFail('runs', error)
  return data ?? []
}

/** Reserve the run. Null when this rule already ran for this key. */
async function claim(a: Actor, r: { ruleId: string | null; channel: Channel; trigger: Trigger; dedupeKey: string; recipient: string }) {
  const { data, error } = await a.admin.from('automation_runs').insert({ user_id: a.userId, rule_id: r.ruleId, channel: r.channel, trigger: r.trigger, dedupe_key: r.dedupeKey.slice(0, 300), recipient: r.recipient.slice(0, 200), status: 'pending' }).select('id').single()
  if (error) {
    if ((error as { code?: string }).code === '23505') return null
    dbFail('claim', error)
  }
  return data!.id as string
}
const finish = (a: Actor, id: string, status: 'sent' | 'failed' | 'skipped', detail: string, messageId?: string | null) => a.admin.from('automation_runs').update({ status, detail: detail.slice(0, 500), message_id: messageId ?? null }).eq('id', id)

/** Whether a channel can send right now. WhatsApp automations are inactive until WhatsApp is connected. */
export async function channelActive(a: Actor, channel: Channel): Promise<boolean> {
  if (channel === 'email') {
    const { data } = await a.admin.from('integration_connections').select('provider, status').eq('user_id', a.userId).in('provider', ['resend', 'sendgrid', 'postmark', 'mailgun']).in('status', ['connected', 'error'])
    return !!data?.length
  }
  const row = await getConnection(a.admin, a.userId, 'whatsapp')
  return !!row && (row.status === 'connected' || row.status === 'error')
}

interface RunInput {
  rule: { id: string; channel: Channel; trigger: Trigger; template_id: string | null; enabled: boolean; name: string }
  dedupeKey: string
  to: string
  vars: TemplateVars
  meta?: { recordRef?: string | null; moduleRef?: string | null; contactRef?: string | null; contactLabel?: string | null }
}

export async function executeRule(a: Actor, ie: IntegrationEnv, x: RunInput): Promise<{ status: 'sent' | 'failed' | 'skipped' | 'duplicate' | 'inactive'; detail: string }> {
  if (!x.rule.enabled) return { status: 'skipped', detail: 'The automation is turned off.' }
  if (!(await channelActive(a, x.rule.channel))) return { status: 'inactive', detail: x.rule.channel === 'whatsapp' ? 'WhatsApp is not connected yet.' : 'No email provider is connected.' }
  if (!x.to) return { status: 'skipped', detail: 'The record has no ' + (x.rule.channel === 'email' ? 'email address.' : 'phone number.') }
  const runId = await claim(a, { ruleId: x.rule.id, channel: x.rule.channel, trigger: x.rule.trigger, dedupeKey: x.dedupeKey, recipient: x.to })
  if (!runId) return { status: 'duplicate', detail: 'Already sent for this record.' }
  const { data: tpl } = x.rule.template_id ? await a.admin.from('message_templates').select('*').eq('id', x.rule.template_id).eq('user_id', a.userId).maybeSingle() : { data: null }
  if (!tpl) {
    await finish(a, runId, 'skipped', 'The automation has no template.')
    return { status: 'skipped', detail: 'The automation has no template.' }
  }
  try {
    if (x.rule.channel === 'email') {
      const text = renderTemplate(tpl.body ?? '', x.vars)
      const html = textToHtml(text)
      const r = await sendEmail(a, ie, { to: x.to, subject: renderTemplate(tpl.subject ?? '', x.vars), text, html }, { source: `automation:${x.rule.trigger}`, ruleId: x.rule.id, recordRef: x.meta?.recordRef, moduleRef: x.meta?.moduleRef, contactRef: x.meta?.contactRef })
      await finish(a, runId, 'sent', `Email sent to ${x.to}`, r.id)
    } else {
      const msg = tpl.wa_template_name
        ? { type: 'template' as const, name: tpl.wa_template_name, language: tpl.wa_language || 'en_US', bodyParams: (tpl.wa_params ?? []).map((p: string) => renderTemplate(`{{${p}}}`, x.vars)) }
        : { type: 'text' as const, text: renderTemplate(tpl.body ?? '', x.vars) }
      const r = await sendWhatsApp(a, ie, x.to, msg, { source: `automation:${x.rule.trigger}`, ruleId: x.rule.id, recordRef: x.meta?.recordRef, contactRef: x.meta?.contactRef, contactLabel: x.meta?.contactLabel })
      await finish(a, runId, 'sent', `WhatsApp ${msg.type === 'template' ? `template ${msg.name}` : 'message'} sent to +${x.to.replace(/^\+/, '')}`, r.message?.id)
    }
    return { status: 'sent', detail: 'Sent' }
  } catch (e) {
    const detail = e instanceof Error ? e.message : 'Sending failed.'
    await finish(a, runId, 'failed', detail)
    return { status: 'failed', detail }
  }
}

export const RunRequest = z.object({
  ruleId: z.string().uuid(),
  recordRef: z.string().min(1).max(120),
  to: z.string().max(200),
  vars: z.record(z.string(), z.string().max(2000)).default({}),
  moduleRef: z.string().max(80).nullable().optional(),
  contactRef: z.string().max(80).nullable().optional(),
  contactLabel: z.string().max(200).nullable().optional(),
})

/** A record-created / form-submitted automation, requested by the browser (where the record lives). */
export async function runForRecord(a: Actor, ie: IntegrationEnv, r: z.infer<typeof RunRequest>) {
  const { data: rule } = await a.admin.from('automation_rules').select('*').eq('id', r.ruleId).eq('user_id', a.userId).maybeSingle()
  if (!rule) throw new ApiError(404, 'not_found', 'That automation no longer exists.')
  if (rule.trigger !== 'record.created' && rule.trigger !== 'form.submitted') throw new ApiError(400, 'bad_request', 'That automation runs on inbound messages only.')
  return executeRule(a, ie, { rule, dedupeKey: `${rule.id}:${r.recordRef}`, to: r.to.trim(), vars: r.vars, meta: { recordRef: r.recordRef, moduleRef: r.moduleRef, contactRef: r.contactRef, contactLabel: r.contactLabel } })
}

const day = () => new Date().toISOString().slice(0, 10)

/** Inbound auto-replies. `conditions.once` = 'conversation' (first message ever) or 'day' (default: once per sender per day). */
export async function onInboundWhatsApp(a: Actor, ie: IntegrationEnv, conv: ConversationRow, m: InboundMessage) {
  const { data: rules } = await a.admin.from('automation_rules').select('*').eq('user_id', a.userId).eq('channel', 'whatsapp').eq('trigger', 'whatsapp.inbound').eq('enabled', true)
  for (const rule of rules ?? []) {
    const once = (rule.conditions as { once?: string })?.once === 'conversation' ? 'conv' : day()
    const name = conv.contact_label ?? conv.profile_name ?? ''
    await executeRule(a, ie, { rule, dedupeKey: `${rule.id}:wa:${m.from}:${once}`, to: m.from, vars: { contact_name: name, first_name: name.split(/\s+/)[0] ?? '', phone: `+${m.from}` }, meta: { contactRef: conv.contact_ref } })
  }
}

export async function onInboundEmail(a: Actor, ie: IntegrationEnv, mail: InboundEmail) {
  const { data: rules } = await a.admin.from('automation_rules').select('*').eq('user_id', a.userId).eq('channel', 'email').eq('trigger', 'email.inbound').eq('enabled', true)
  for (const rule of rules ?? []) {
    const once = (rule.conditions as { once?: string })?.once === 'sender' ? 'sender' : day()
    const name = mail.fromName ?? ''
    await executeRule(a, ie, { rule, dedupeKey: `${rule.id}:mail:${mail.from.toLowerCase()}:${once}`, to: mail.from, vars: { contact_name: name || mail.from, first_name: name.split(/\s+/)[0] ?? '', email: mail.from } })
  }
}
