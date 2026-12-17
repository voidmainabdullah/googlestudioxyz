import { z } from 'zod'
import { getConnector, listConnectors, resolveSyncPrefs } from '#/lib/integrations/registry'
import type { Ticket } from '#/lib/integrations/support'
import type { Ctx } from '#/server/context'
import { ApiError, json, readJson } from '#/server/http'
import './index'
import { listRules, listRuns, listTemplates, RuleInput, RunRequest, runForRecord, saveRule, saveTemplate, TemplateInput, deleteRule, deleteTemplate, channelActive } from './automation'
import { sendEmail } from './email'
import { publicOrigin, readIntegrationEnv, type IntegrationEnv } from './env'
import { getProviderAccessToken, OAUTH_CALLBACK_PATH, startOAuth } from './oauth'
import { getConnectorServer } from './serverRegistry'
import { clearError, connectorMissing, disconnect, getConnection, listConnections, logEvent, markError, readCredentials, saveConnection, sealCredentials, toState } from './store'
import { addAttachment, addComment, addEventRow, attachmentUrl, autoLinkTickets, CommentInput, createTicket, getSupportSettings, getTicket, LinkInput, listTickets, saveSupportSettings, SettingsInput, TicketFilters, TicketInput, TicketPatch, updateTicket } from './tickets'
import * as wa from './whatsapp'
import { pushComment, pushTicket, syncZendesk } from './zendesk'

/**
 * /api/integrations/<path>. Every route here runs for a verified user (the route file calls requireUser first); the user id
 * always comes from the session. Responses never contain credentials.
 */
type Handler = (a: { ctx: Ctx; ie: IntegrationEnv; request: Request; params: string[] }) => Promise<Response | unknown>
const routes: { method: string; pattern: RegExp; run: Handler }[] = []
const on = (method: string, path: string, run: Handler) => routes.push({ method, pattern: new RegExp(`^${path.replace(/:[a-z]+/g, '([^/]+)')}$`), run })

const Uuid = z.string().uuid()
const parse = <T>(schema: z.ZodType<T>) => (v: unknown) => schema.parse(v)
const connectorOr404 = (id: string) => {
  const def = getConnector(id)
  if (!def) throw new ApiError(404, 'not_found', 'Unknown integration.')
  return def
}
const author = (ctx: Ctx) => ctx.email ?? 'You'

// ---------------------------------------------------------------- connectors (framework)

function publicConfigFor(id: string, ie: IntegrationEnv, request: Request, row: Awaited<ReturnType<typeof getConnection>>): Record<string, string> {
  const origin = publicOrigin(ie, request)
  const def = getConnector(id)!
  const out: Record<string, string> = { ...(getConnectorServer(id).publicConfig?.(ie) ?? {}) }
  if (def.oauth) out.redirectUri = origin + OAUTH_CALLBACK_PATH(id)
  if (def.category === 'email' && (row?.config as { inbound_key?: string })?.inbound_key && row?.status !== 'disconnected') out.inboundUrl = `${origin}/api/webhooks/email/${id}/${(row!.config as { inbound_key: string }).inbound_key}`
  if (id === 'whatsapp') out.webhookUrl = `${origin}/api/webhooks/whatsapp`
  if (id === 'zendesk' && (row?.config as { webhook_key?: string })?.webhook_key && row?.status !== 'disconnected') out.webhookUrl = `${origin}/api/webhooks/zendesk/${(row!.config as { webhook_key: string }).webhook_key}`
  return out
}

on('GET', 'connectors', async ({ ctx, ie, request }) => {
  const rows = await listConnections(ctx.admin, ctx.userId)
  const defs = listConnectors()
  const states = defs.map((d) => {
    const row = rows.find((r) => r.provider === d.id) ?? null
    return toState(d, row, connectorMissing(d, ie), publicConfigFor(d.id, ie, request, row))
  })
  return json({ ok: true, definitions: defs, states })
})

on('GET', 'connectors/:id/events', async ({ ctx, params }) => {
  connectorOr404(params[0])
  const { data } = await ctx.admin.from('integration_events').select('id, provider, level, message, created_at').eq('user_id', ctx.userId).eq('provider', params[0]).order('created_at', { ascending: false }).limit(50)
  return { ok: true, events: data ?? [] }
})

const ConnectBody = z.object({ fields: z.record(z.string(), z.string().max(2000)).default({}) })
on('POST', 'connectors/:id/connect', async ({ ctx, ie, request, params }) => {
  const def = connectorOr404(params[0])
  const missing = connectorMissing(def, ie)
  if (missing.length) throw new ApiError(503, 'setup_required', `Setup required: set ${missing.join(' and ')} on the server.`, { missing })
  if (def.auth === 'oauth') return { ok: true, ...(await startOAuth(ctx, ie, def.id, request)) }
  if (def.auth === 'embedded_signup') throw new ApiError(400, 'bad_request', `${def.name} connects with its own signup button.`)
  const body = await readJson(request, parse(ConnectBody))
  const hooks = getConnectorServer(def.id)
  const existing = await getConnection(ctx.admin, ctx.userId, def.id)
  const existingCredentials = existing ? await readCredentials(ie, existing).catch(() => null) : null
  let result
  try {
    result = hooks.connect ? await hooks.connect({ ctx, ie, fields: body.fields, existing, existingCredentials }) : ((await hooks.test?.({ ctx, ie, row: existing, credentials: existingCredentials })) ?? {})
  } catch (e) {
    await logEvent(ctx.admin, ctx.userId, def.id, 'error', `Connecting failed: ${e instanceof Error ? e.message : 'unknown error'}`)
    throw e
  }
  const r = result as { accountLabel?: string; externalId?: string; config?: Record<string, unknown>; credentials?: Record<string, unknown> }
  await saveConnection(ctx.admin, ctx.userId, def.id, {
    status: 'connected',
    account_label: r.accountLabel ?? existing?.account_label ?? null,
    external_id: r.externalId ?? existing?.external_id ?? null,
    config: { ...(existing?.config ?? {}), ...(r.config ?? {}) },
    ...(r.credentials ? { credentials_enc: await sealCredentials(ie, r.credentials) } : {}),
    connected_at: new Date().toISOString(),
    disconnected_at: null,
    last_error: null,
    last_error_at: null,
  })
  await logEvent(ctx.admin, ctx.userId, def.id, 'info', `Connected${r.accountLabel ? ` (${r.accountLabel})` : ''}.`)
  return { ok: true }
})

on('POST', 'connectors/:id/test', async ({ ctx, ie, params }) => {
  const def = connectorOr404(params[0])
  const row = await getConnection(ctx.admin, ctx.userId, def.id)
  if (!row || row.status === 'disconnected') throw new ApiError(409, 'not_connected', `${def.name} is not connected.`)
  const hooks = getConnectorServer(def.id)
  try {
    const credentials = await readCredentials(ie, row)
    if (def.auth === 'oauth' && !hooks.test) {
      await getProviderAccessToken(ctx, def.id, ie)
      await clearError(ctx.admin, ctx.userId, def.id)
      return { ok: true, detail: 'The access token is valid.' }
    }
    const r = (await hooks.test?.({ ctx, ie, row, credentials })) ?? {}
    if (r.accountLabel) await saveConnection(ctx.admin, ctx.userId, def.id, { account_label: r.accountLabel })
    await clearError(ctx.admin, ctx.userId, def.id)
    await logEvent(ctx.admin, ctx.userId, def.id, 'info', `Test passed${r.detail ? `: ${r.detail}` : '.'}`)
    return { ok: true, detail: r.detail ?? 'The connection works.' }
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'The test failed.'
    await markError(ctx.admin, ctx.userId, def.id, msg)
    throw e instanceof ApiError ? e : new ApiError(502, 'test_failed', msg)
  }
})

const PrefsBody = z.object({ syncPrefs: z.record(z.string(), z.union([z.boolean(), z.string().max(60)])) })
on('POST', 'connectors/:id/prefs', async ({ ctx, request, params }) => {
  const def = connectorOr404(params[0])
  const body = await readJson(request, parse(PrefsBody))
  const row = await getConnection(ctx.admin, ctx.userId, def.id)
  const prefs = resolveSyncPrefs(def.syncOptions, { ...(row?.sync_prefs ?? {}), ...body.syncPrefs })
  await saveConnection(ctx.admin, ctx.userId, def.id, { sync_prefs: prefs, ...(row ? {} : { status: 'disconnected' }) })
  return { ok: true, syncPrefs: prefs }
})

on('POST', 'connectors/:id/disconnect', async ({ ctx, ie, params }) => {
  const def = connectorOr404(params[0])
  const row = await getConnection(ctx.admin, ctx.userId, def.id)
  if (!row || row.status === 'disconnected') return { ok: true }
  const hooks = getConnectorServer(def.id)
  if (hooks.onDisconnect) {
    try {
      await hooks.onDisconnect({ ctx, ie, row, credentials: await readCredentials(ie, row).catch(() => null) })
    } catch (e) {
      await logEvent(ctx.admin, ctx.userId, def.id, 'warning', `Cleanup at ${def.name} did not finish: ${e instanceof Error ? e.message : 'unknown error'}`)
    }
  }
  await disconnect(ctx.admin, ctx.userId, def.id)
  return { ok: true }
})

// ---------------------------------------------------------------- WhatsApp

const SignupBody = z.object({ code: z.string().min(10).max(2000), wabaId: z.string().regex(/^\d{5,25}$/).optional(), phoneNumberId: z.string().regex(/^\d{5,25}$/).optional() })
on('POST', 'whatsapp/embedded-signup', async ({ ctx, ie, request }) => {
  const missing = connectorMissing(getConnector('whatsapp')!, ie)
  if (missing.length) throw new ApiError(503, 'setup_required', `Setup required: set ${missing.join(' and ')} on the server.`, { missing })
  const body = await readJson(request, parse(SignupBody))
  try {
    const row = await wa.connectWhatsApp(ctx, ie, body)
    return { ok: true, accountLabel: row.account_label }
  } catch (e) {
    await logEvent(ctx.admin, ctx.userId, 'whatsapp', 'error', `Embedded Signup failed: ${e instanceof Error ? e.message : 'unknown error'}`)
    if (e instanceof wa.GraphError) throw new ApiError(502, 'whatsapp_error', `WhatsApp: ${e.message}`)
    throw e
  }
})

on('GET', 'whatsapp/conversations', async ({ ctx }) => {
  const { data } = await ctx.admin.from('whatsapp_conversations').select('*').eq('user_id', ctx.userId).order('last_message_at', { ascending: false, nullsFirst: false }).limit(500)
  return { ok: true, conversations: data ?? [] }
})

on('GET', 'whatsapp/conversations/:id/messages', async ({ ctx, ie, params }) => {
  const id = Uuid.parse(params[0])
  const { data: conv } = await ctx.admin.from('whatsapp_conversations').select('*').eq('id', id).eq('user_id', ctx.userId).maybeSingle()
  if (!conv) throw new ApiError(404, 'not_found', 'That conversation was not found.')
  const { data: messages } = await ctx.admin.from('whatsapp_messages').select('id, direction, wa_message_id, type, body, media_id, media_mime, media_name, template_name, status, error, source, created_at, status_updated_at').eq('conversation_id', id).eq('user_id', ctx.userId).order('created_at', { ascending: true }).limit(1000)
  if (conv.unread > 0) {
    await ctx.admin.from('whatsapp_conversations').update({ unread: 0 }).eq('id', id)
    const row = await getConnection(ctx.admin, ctx.userId, 'whatsapp')
    const lastIn = [...(messages ?? [])].reverse().find((m) => m.direction === 'in' && m.wa_message_id)
    if (row && resolveSyncPrefs(getConnector('whatsapp')?.syncOptions, row.sync_prefs).mark_read && lastIn) await wa.markRead(ctx, ie, lastIn.wa_message_id!).catch(() => undefined)
  }
  return { ok: true, conversation: { ...conv, unread: 0 }, messages: messages ?? [] }
})

const LinkBody = z.object({ contactRef: z.string().max(80).nullable(), contactLabel: z.string().max(200).nullable().optional(), companyRef: z.string().max(80).nullable().optional() })
on('POST', 'whatsapp/conversations/:id/link', async ({ ctx, request, params }) => {
  const id = Uuid.parse(params[0])
  const b = await readJson(request, parse(LinkBody))
  await ctx.admin.from('whatsapp_conversations').update({ contact_ref: b.contactRef, contact_label: b.contactLabel ?? null, company_ref: b.companyRef ?? null }).eq('id', id).eq('user_id', ctx.userId)
  return { ok: true }
})

const BatchLink = z.object({ items: z.array(LinkBody.extend({ id: Uuid })).max(200) })
on('POST', 'whatsapp/conversations/link-batch', async ({ ctx, request }) => {
  const b = await readJson(request, parse(BatchLink))
  let linked = 0
  for (const it of b.items) {
    const { data } = await ctx.admin.from('whatsapp_conversations').update({ contact_ref: it.contactRef, contact_label: it.contactLabel ?? null, company_ref: it.companyRef ?? null }).eq('id', it.id).eq('user_id', ctx.userId).is('contact_ref', null).select('id')
    linked += data?.length ?? 0
  }
  return { ok: true, linked }
})

const Outgoing = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().trim().min(1).max(4096), previewUrl: z.boolean().optional() }),
  z.object({ type: z.literal('template'), name: z.string().regex(/^[a-z0-9_]{1,512}$/), language: z.string().min(2).max(15), bodyParams: z.array(z.string().max(1000)).max(20).optional() }),
  z.object({ type: z.literal('media'), kind: z.enum(['image', 'video', 'audio', 'document']), mediaId: z.string().min(1).max(100), caption: z.string().max(1024).optional(), filename: z.string().max(240).optional(), mime: z.string().max(120).optional() }),
])
const SendBody = z.object({ to: z.string().min(5).max(30), message: Outgoing, contactRef: z.string().max(80).nullable().optional(), contactLabel: z.string().max(200).nullable().optional(), recordRef: z.string().max(120).nullable().optional() })
on('POST', 'whatsapp/send', async ({ ctx, ie, request }) => {
  const b = await readJson(request, parse(SendBody))
  const r = await wa.sendWhatsApp(ctx, ie, b.to, b.message, { source: 'manual', contactRef: b.contactRef, contactLabel: b.contactLabel, recordRef: b.recordRef })
  return { ok: true, ...r }
})

on('POST', 'whatsapp/media', async ({ ctx, ie, request }) => {
  let form: FormData
  try {
    form = await request.formData()
  } catch {
    throw new ApiError(400, 'bad_request', 'The upload could not be read.')
  }
  const file = form.get('file')
  if (!file || typeof file === 'string') throw new ApiError(400, 'bad_request', 'No file was attached.')
  return { ok: true, media: await wa.uploadMedia(ctx, ie, file as File) }
})

on('GET', 'whatsapp/media/:id', async ({ ctx, ie, params }) => wa.downloadMedia(ctx, ie, decodeURIComponent(params[0])))

on('GET', 'whatsapp/templates', async ({ ctx, ie }) => ({ ok: true, templates: await wa.listTemplates(ctx, ie) }))

const WaTemplateBody = z.object({ name: z.string().regex(/^[a-z0-9_]{1,512}$/, 'Use lowercase letters, digits and underscores'), language: z.string().min(2).max(15), category: z.enum(['MARKETING', 'UTILITY', 'AUTHENTICATION']), body: z.string().trim().min(1).max(1024), examples: z.array(z.string().max(200)).max(20).optional() })
on('POST', 'whatsapp/templates', async ({ ctx, ie, request }) => {
  const b = await readJson(request, parse(WaTemplateBody))
  const r = await wa.createTemplate(ctx, ie, b)
  await logEvent(ctx.admin, ctx.userId, 'whatsapp', 'info', `Template "${b.name}" submitted to Meta for review.`)
  return { ok: true, result: r }
})

// ---------------------------------------------------------------- email

const EmailBody = z.object({ to: z.string().trim().email().max(200), subject: z.string().trim().min(1).max(300), text: z.string().min(1).max(50_000), html: z.string().max(100_000).optional(), contactRef: z.string().max(80).nullable().optional(), recordRef: z.string().max(120).nullable().optional(), moduleRef: z.string().max(80).nullable().optional(), source: z.enum(['manual', 'form_confirmation']).default('manual') })
on('POST', 'email/send', async ({ ctx, ie, request }) => {
  const b = await readJson(request, parse(EmailBody))
  return { ok: true, ...(await sendEmail(ctx, ie, { to: b.to, subject: b.subject, text: b.text, html: b.html }, { source: b.source, contactRef: b.contactRef, recordRef: b.recordRef, moduleRef: b.moduleRef })) }
})

on('GET', 'email/messages', async ({ ctx }) => {
  const { data } = await ctx.admin.from('email_messages').select('id, direction, provider, from_address, to_address, subject, status, error, source, record_ref, contact_ref, ticket_id, created_at').eq('user_id', ctx.userId).order('created_at', { ascending: false }).limit(200)
  return { ok: true, messages: data ?? [] }
})

// ---------------------------------------------------------------- automations

on('GET', 'automation', async ({ ctx }) => {
  const [templates, rules, runs, email, whatsapp] = await Promise.all([listTemplates(ctx), listRules(ctx), listRuns(ctx), channelActive(ctx, 'email'), channelActive(ctx, 'whatsapp')])
  return { ok: true, templates, rules, runs, active: { email, whatsapp } }
})
on('POST', 'automation/templates', async ({ ctx, request }) => ({ ok: true, template: await saveTemplate(ctx, await readJson(request, parse(TemplateInput))) }))
on('DELETE', 'automation/templates/:id', async ({ ctx, params }) => (await deleteTemplate(ctx, Uuid.parse(params[0])), { ok: true }))
on('POST', 'automation/rules', async ({ ctx, request }) => ({ ok: true, rule: await saveRule(ctx, await readJson(request, parse(RuleInput))) }))
on('DELETE', 'automation/rules/:id', async ({ ctx, params }) => (await deleteRule(ctx, Uuid.parse(params[0])), { ok: true }))
on('POST', 'automation/run', async ({ ctx, ie, request }) => ({ ok: true, result: await runForRecord(ctx, ie, await readJson(request, parse(RunRequest))) }))

// ---------------------------------------------------------------- support

/** In "Zendesk only" / "Both" modes, a Zedue change goes to Zendesk right away; a failure is recorded and retried by the next sync. */
async function writeThrough(ctx: Ctx, ie: IntegrationEnv, t: Ticket): Promise<{ ticket: Ticket; warning?: string }> {
  const s = await getSupportSettings(ctx)
  if (s.mode === 'native') return { ticket: t }
  const row = await getConnection(ctx.admin, ctx.userId, 'zendesk')
  if (!row || row.status === 'disconnected') return { ticket: t, warning: s.mode === 'zendesk' ? 'Zendesk is not connected, so this ticket was saved in Zedue only.' : undefined }
  try {
    return { ticket: await pushTicket(ctx, ie, t) }
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Zendesk did not accept the change.'
    await addEventRow(ctx, t.id, { kind: 'sync', body: `Not sent to Zendesk yet: ${msg}`, author: 'Zendesk sync' })
    await logEvent(ctx.admin, ctx.userId, 'zendesk', 'error', `Ticket #${t.number}: ${msg}`)
    return { ticket: t, warning: `Saved in Zedue; Zendesk will be updated on the next sync (${msg}).` }
  }
}

on('GET', 'support/settings', async ({ ctx }) => {
  const zd = await getConnection(ctx.admin, ctx.userId, 'zendesk')
  return { ok: true, settings: await getSupportSettings(ctx), zendesk: { connected: !!zd && zd.status !== 'disconnected' && zd.status !== 'pending', status: zd?.status ?? null, lastSyncAt: zd?.last_sync_at ?? null, lastError: zd?.last_error ?? null }, emailActive: await channelActive(ctx, 'email') }
})
on('POST', 'support/settings', async ({ ctx, request }) => ({ ok: true, settings: await saveSupportSettings(ctx, await readJson(request, parse(SettingsInput))) }))

on('GET', 'support/tickets', async ({ ctx, request }) => {
  const sp = Object.fromEntries(new URL(request.url).searchParams)
  const filters = TicketFilters.parse({ ...sp, unlinked: sp.unlinked === '1' ? true : undefined })
  return { ok: true, tickets: await listTickets(ctx, filters) }
})
on('POST', 'support/tickets', async ({ ctx, ie, request }) => {
  const t = await createTicket(ctx, await readJson(request, parse(TicketInput)), { author: author(ctx) })
  return { ok: true, ...(await writeThrough(ctx, ie, t)) }
})
on('GET', 'support/tickets/:id', async ({ ctx, params }) => ({ ok: true, ...(await getTicket(ctx, Uuid.parse(params[0]))) }))
on('POST', 'support/tickets/:id/update', async ({ ctx, ie, request, params }) => {
  const t = await updateTicket(ctx, Uuid.parse(params[0]), await readJson(request, parse(TicketPatch)), author(ctx))
  return { ok: true, ...(await writeThrough(ctx, ie, t)) }
})
on('POST', 'support/tickets/:id/comments', async ({ ctx, ie, request, params }) => {
  const id = Uuid.parse(params[0])
  const b = await readJson(request, parse(CommentInput))
  const ev = await addComment(ctx, id, b, author(ctx))
  const { ticket } = await getTicket(ctx, id)
  const warnings: string[] = []
  const s = await getSupportSettings(ctx)
  if (s.mode !== 'native' && ticket.zendesk_id != null) await pushComment(ctx, ie, ticket, b.body, b.kind === 'comment').catch((e) => warnings.push(`Not sent to Zendesk: ${e instanceof Error ? e.message : 'error'}`))
  if (b.kind === 'comment' && b.emailRequester && ticket.requester_email && ticket.zendesk_id == null) {
    try {
      await sendEmail(ctx, ie, { to: ticket.requester_email, subject: `Re: ${ticket.subject} [Ticket #${ticket.number}]`, text: b.body }, { source: 'ticket_reply', ticketId: ticket.id, contactRef: ticket.contact_ref })
      await addEventRow(ctx, id, { kind: 'email', body: `Reply emailed to ${ticket.requester_email}`, author: author(ctx) })
    } catch (e) {
      warnings.push(`The reply was saved but not emailed: ${e instanceof Error ? e.message : 'error'}`)
    }
  }
  return { ok: true, event: ev, warnings }
})
on('POST', 'support/tickets/:id/attachments', async ({ ctx, request, params }) => {
  let form: FormData
  try {
    form = await request.formData()
  } catch {
    throw new ApiError(400, 'bad_request', 'The upload could not be read.')
  }
  const file = form.get('file')
  if (!file || typeof file === 'string') throw new ApiError(400, 'bad_request', 'No file was attached.')
  return { ok: true, event: await addAttachment(ctx, Uuid.parse(params[0]), file as File, author(ctx)) }
})
on('GET', 'support/attachments/:id', async ({ ctx, params }) => ({ ok: true, url: await attachmentUrl(ctx, Uuid.parse(params[0])) }))
on('POST', 'support/link', async ({ ctx, request }) => ({ ok: true, linked: await autoLinkTickets(ctx, (await readJson(request, parse(LinkInput))).items) }))
on('POST', 'support/zendesk/sync', async ({ ctx, ie }) => ({ ok: true, report: await syncZendesk(ctx, ie) }))

// ---------------------------------------------------------------- dispatch

export async function handleIntegrations(ctx: Ctx, method: string, path: string, request: Request): Promise<Response | unknown> {
  const ie = readIntegrationEnv()
  for (const r of routes) {
    if (r.method !== method) continue
    const m = r.pattern.exec(path)
    if (m) {
      try {
        return await r.run({ ctx, ie, request, params: m.slice(1) })
      } catch (e) {
        if (e instanceof z.ZodError) throw new ApiError(400, 'bad_request', e.issues[0]?.message ?? 'That request was not understood.')
        if (e instanceof wa.GraphError) throw new ApiError(502, 'whatsapp_error', `WhatsApp: ${e.message}`)
        throw e
      }
    }
  }
  throw new ApiError(404, 'not_found', 'Unknown integrations endpoint.')
}
