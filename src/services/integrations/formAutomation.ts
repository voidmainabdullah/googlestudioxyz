import { create } from 'zustand'
import { addDays, format } from 'date-fns'
import type { CrmRecord, Form, Module } from '#/types'
import { renderTemplate, textToHtml } from '#/lib/integrations/templating'
import { useAuthStore } from '#/genius/auth/authStore'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore, type WriteResult } from '#/stores/recordStore'
import { useUserStore } from '#/stores/userStore'
import { logActivity } from '#/stores/activityStore'
import { ensureTasksModule } from '#/services/moduleService'
import { nowIso, uid } from '#/utils/id'
import { isEmpty } from '#/utils/fieldTypes'
import { makeCtx, recordTitle } from '#/utils/records'
import { integrationsApi } from './client'
import { emailDomain, emailField, findByEmailOrPhone, findCompany, findModuleByKind, phoneField, recordEmail, relationTo, varsForRecord } from './crmMatch'
import { runFormRules } from './automationRunner'

/**
 * Form submission automation: save to the CRM, match an existing record by email / phone (update it instead of creating a
 * duplicate), link the company and deal, create a follow-up task, send a confirmation email, and keep a history of what
 * happened. Settings and history are kept in this browser next to the forms themselves.
 */
export interface FormAutomationConfig {
  enabled: boolean
  /** match an existing record of the form's module before creating one */
  dedupe: 'email_phone' | 'email' | 'off'
  /** form field (text) holding the company name; empty: use the email domain only */
  companyFieldId?: string
  linkCompany: boolean
  createCompany: boolean
  createDeal: boolean
  createTask: boolean
  taskTitle: string
  taskDueDays: number
  taskAssigneeId?: string
  sendConfirmation: boolean
  confirmationSubject: string
  confirmationBody: string
}

export const DEFAULT_FORM_AUTOMATION: FormAutomationConfig = {
  enabled: false,
  dedupe: 'email_phone',
  linkCompany: true,
  createCompany: true,
  createDeal: false,
  createTask: true,
  taskTitle: 'Follow up with {{contact_name}}',
  taskDueDays: 1,
  sendConfirmation: false,
  confirmationSubject: 'Thanks, {{first_name|there}} — we received your message',
  confirmationBody: 'Hi {{first_name|there}},\n\nThanks for getting in touch. We have received your details and will get back to you shortly.\n\nBest regards',
}

export interface FormSubmissionLog {
  id: string
  formId: string
  at: string
  recordId?: string
  action: 'created' | 'updated' | 'failed'
  companyId?: string
  dealId?: string
  taskId?: string
  email: 'sent' | 'failed' | 'skipped' | 'off'
  whatsappRules: number
  detail: string
}

const KEY = 'genicrm.formAutomation.v1'
const MAX_LOG = 500

interface State {
  configs: Record<string, FormAutomationConfig>
  log: FormSubmissionLog[]
  setConfig: (formId: string, c: FormAutomationConfig) => void
  addLog: (l: FormSubmissionLog) => void
  patchLog: (id: string, p: Partial<FormSubmissionLog>) => void
}

const load = (): Pick<State, 'configs' | 'log'> => {
  if (typeof localStorage === 'undefined') return { configs: {}, log: [] }
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return { configs: v.configs ?? {}, log: Array.isArray(v.log) ? v.log : [] }
  } catch {
    return { configs: {}, log: [] }
  }
}

export const useFormAutomationStore = create<State>((set) => ({
  ...load(),
  setConfig: (formId, c) => set((s) => ({ configs: { ...s.configs, [formId]: c } })),
  addLog: (l) => set((s) => ({ log: [l, ...s.log].slice(0, MAX_LOG) })),
  patchLog: (id, p) => set((s) => ({ log: s.log.map((l) => (l.id === id ? { ...l, ...p } : l)) })),
}))

if (typeof window !== 'undefined') {
  useFormAutomationStore.subscribe((s) => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ configs: s.configs, log: s.log }))
    } catch {
      /* storage full: settings still apply for this session */
    }
  })
}

export const formAutomationFor = (formId: string): FormAutomationConfig => ({ ...DEFAULT_FORM_AUTOMATION, ...(useFormAutomationStore.getState().configs[formId] ?? {}) })

const nonEmpty = (m: Module, data: Record<string, unknown>) => Object.fromEntries(Object.entries(data).filter(([k, v]) => m.fields.some((f) => f.id === k) && !isEmpty(v)))

const relValue = (f: { relation?: { cardinality: string } }, id: string, prev: unknown) => {
  const many = f.relation?.cardinality === 'many-to-many' || f.relation?.cardinality === 'one-to-many'
  if (!many) return id
  const ids = Array.isArray(prev) ? (prev as string[]) : []
  return ids.includes(id) ? ids : [...ids, id]
}

/**
 * Handle one public form submission. Returns the same shape as recordStore.create so the form can show validation errors.
 * The CRM write happens synchronously; email and WhatsApp follow-ups run in the background and update the history entry.
 */
export function handleFormSubmission(form: Form, m: Module, data: Record<string, unknown>): WriteResult {
  const cfg = formAutomationFor(form.id)
  const rs = useRecordStore.getState()
  const logId = uid('fsub')
  if (!cfg.enabled) {
    const res = rs.create(m.id, data, { source: form.id })
    if (res.record) void runFormRules(form, m, res.record, logId).catch(() => 0)
    return res
  }

  const modules = useModuleStore.getState().modules
  const users = useUserStore.getState().users
  const ef = emailField(m)
  const pf = phoneField(m)
  const email = ef ? String(data[ef.id] ?? '') : ''
  const phone = cfg.dedupe === 'email_phone' && pf ? String(data[pf.id] ?? '') : ''
  const existing = cfg.dedupe === 'off' ? undefined : findByEmailOrPhone(m, rs.records, { email, phone })

  let res: WriteResult
  let action: FormSubmissionLog['action']
  if (existing) {
    res = rs.update(existing.id, nonEmpty(m, data), { source: form.id }) ?? { errors: { _: 'The matching record no longer exists' } }
    action = 'updated'
  } else {
    res = rs.create(m.id, data, { source: form.id })
    action = 'created'
  }
  if (!res.record) {
    useFormAutomationStore.getState().addLog({ id: logId, formId: form.id, at: nowIso(), action: 'failed', email: 'skipped', whatsappRules: 0, detail: Object.values(res.errors)[0] ?? 'Could not save the response' })
    return res
  }
  let rec: CrmRecord = res.record
  const notes: string[] = [action === 'updated' ? 'Matched an existing record and updated it' : 'Created a new record']

  // company
  let companyId: string | undefined
  const companyMod = findModuleByKind(modules, 'company', m.workspaceId)
  const companyRel = relationTo(m, companyMod)
  if (cfg.linkCompany && companyMod && companyRel && companyMod.id !== m.id) {
    const name = cfg.companyFieldId ? String(data[cfg.companyFieldId] ?? '').trim() : ''
    const domain = emailDomain(email)
    let company = findCompany(companyMod, useRecordStore.getState().records, { name, domain }, modules, users)
    if (!company && cfg.createCompany && name) {
      const titleId = companyMod.titleFieldId ?? companyMod.fields.find((f) => f.type === 'shortText')?.id
      const c = titleId ? rs.create(companyMod.id, { [titleId]: name }, { source: form.id, validate: false }) : null
      if (c?.record) {
        company = c.record
        notes.push(`Created company "${name}"`)
      }
    }
    if (company) {
      companyId = company.id
      const u = rs.update(rec.id, { [companyRel.id]: relValue(companyRel, company.id, rec.data[companyRel.id]) }, { source: form.id, validate: false })
      if (u?.record) rec = u.record
      notes.push('Linked to the company')
    }
  }

  // deal
  let dealId: string | undefined
  const dealMod = findModuleByKind(modules, 'deal', m.workspaceId)
  if (cfg.createDeal && dealMod && dealMod.id !== m.id) {
    const ctx = makeCtx(modules, useRecordStore.getState().records, users)
    const titleId = dealMod.titleFieldId ?? dealMod.fields.find((f) => f.type === 'shortText')?.id
    const toContact = relationTo(dealMod, m)
    const toCompany = relationTo(dealMod, companyMod)
    const d: Record<string, unknown> = {}
    if (titleId) d[titleId] = `${recordTitle(m, rec, ctx)} — ${form.name}`
    if (toContact) d[toContact.id] = relValue(toContact, rec.id, undefined)
    if (toCompany && companyId) d[toCompany.id] = relValue(toCompany, companyId, undefined)
    const created = rs.create(dealMod.id, d, { source: form.id, validate: false })
    if (created.record) {
      dealId = created.record.id
      notes.push(`Created a ${dealMod.singularName ?? 'deal'}`)
      const back = relationTo(m, dealMod)
      if (back) {
        const u = rs.update(rec.id, { [back.id]: relValue(back, dealId, rec.data[back.id]) }, { source: form.id, validate: false })
        if (u?.record) rec = u.record
      }
    }
  }

  const vars = varsForRecord(m, rec, modules, useRecordStore.getState().records, users)

  // follow-up task
  let taskId: string | undefined
  if (cfg.createTask) {
    const tm = ensureTasksModule(m.workspaceId)
    const has = (id: string) => tm.fields.some((f) => f.id === id)
    const t: Record<string, unknown> = {}
    if (has('title')) t.title = renderTemplate(cfg.taskTitle || 'Follow up', vars).slice(0, 200) || 'Follow up'
    if (has('due')) t.due = format(addDays(new Date(), Math.max(0, cfg.taskDueDays)), 'yyyy-MM-dd')
    if (has('assignee') && cfg.taskAssigneeId) t.assignee = cfg.taskAssigneeId
    if (has('related')) t.related = `${m.singularName ?? m.name}: ${vars.record_title}`
    if (has('notes')) t.notes = `From form "${form.name}" (${action === 'updated' ? 'existing record updated' : 'new record'}).`
    const created = useRecordStore.getState().create(tm.id, t, { source: form.id, validate: false })
    if (created.record) {
      taskId = created.record.id
      notes.push('Created a follow-up task')
    }
  }

  logActivity({ workspaceId: m.workspaceId, action: 'form_submission', entity: 'form', moduleId: m.id, recordId: rec.id, description: `Form "${form.name}": ${notes.join(', ').toLowerCase()}` })

  const to = recordEmail(m, rec)
  const signedIn = useAuthStore.getState().status === 'signedIn'
  const emailState: FormSubmissionLog['email'] = !cfg.sendConfirmation ? 'off' : !to || !signedIn ? 'skipped' : 'sent'
  useFormAutomationStore.getState().addLog({ id: logId, formId: form.id, at: nowIso(), recordId: rec.id, action, companyId, dealId, taskId, email: emailState, whatsappRules: 0, detail: [...notes, cfg.sendConfirmation && !to ? 'No email address for the confirmation' : '', cfg.sendConfirmation && to && !signedIn ? 'Confirmation not sent: sign in to send email' : ''].filter(Boolean).join(' · ') })

  const finalRec = rec
  void (async () => {
    if (emailState === 'sent') {
      const text = renderTemplate(cfg.confirmationBody, vars)
      try {
        await integrationsApi.sendEmail({ to, subject: renderTemplate(cfg.confirmationSubject, vars), text, html: textToHtml(text), recordRef: finalRec.id, moduleRef: m.id, source: 'form_confirmation' })
      } catch (e) {
        const st = useFormAutomationStore.getState()
        st.patchLog(logId, { email: 'failed', detail: `${st.log.find((l) => l.id === logId)?.detail ?? ''} · Confirmation failed: ${e instanceof Error ? e.message : 'error'}` })
      }
    }
    const n = await runFormRules(form, m, finalRec, logId).catch(() => 0)
    if (n) useFormAutomationStore.getState().patchLog(logId, { whatsappRules: n })
  })()
  return { record: rec }
}
