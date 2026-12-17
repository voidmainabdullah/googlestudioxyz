import type { CrmRecord, Form, Module } from '#/types'
import { useAuthStore } from '#/genius/auth/authStore'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useUserStore } from '#/stores/userStore'
import { logActivity } from '#/stores/activityStore'
import { onRecordEvent } from '#/utils/events'
import { toast } from '#/utils/toast'
import { integrationsApi, type AutomationRule } from './client'
import { findModuleByKind, recordEmail, recordPhone, varsForRecord } from './crmMatch'

/**
 * Runs "record created" and "form submitted" email / WhatsApp automations. Records live in this browser, so the trigger is
 * detected here; the server renders the template, checks the channel is connected (WhatsApp rules stay inactive until it is)
 * and sends at most once per rule and record. A burst of creations (an import, a bulk paste) is never auto-messaged.
 */
const CACHE_MS = 60_000
const BURST_WINDOW_MS = 10_000
const BURST_LIMIT = 10

let cache: { at: number; rules: AutomationRule[] } | null = null
let pending: Promise<AutomationRule[]> | null = null

export function invalidateAutomationRules() {
  cache = null
}

async function loadRules(): Promise<AutomationRule[]> {
  if (useAuthStore.getState().status !== 'signedIn') return []
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rules
  pending ??= integrationsApi
    .automation()
    .then((d) => {
      cache = { at: Date.now(), rules: d.rules.filter((r) => r.enabled) }
      return cache.rules
    })
    .catch(() => {
      cache = { at: Date.now(), rules: [] }
      return []
    })
    .finally(() => {
      pending = null
    })
  return pending
}

const ctx = () => ({ modules: useModuleStore.getState().modules, records: useRecordStore.getState().records, users: useUserStore.getState().users })

function recipientFor(rule: AutomationRule, m: Module, r: CrmRecord): string {
  if (rule.recipient_field) {
    const v = r.data[rule.recipient_field]
    if (typeof v === 'string' || typeof v === 'number') return String(v).trim()
  }
  return rule.channel === 'email' ? recordEmail(m, r) : recordPhone(m, r)
}

async function run(rule: AutomationRule, m: Module, r: CrmRecord, recordRef: string) {
  const { modules, records, users } = ctx()
  const vars = varsForRecord(m, r, modules, records, users)
  const isContact = findModuleByKind(modules, 'contact', m.workspaceId)?.id === m.id
  const to = recipientFor(rule, m, r)
  if (!to) return
  try {
    const { result } = await integrationsApi.runRule({ ruleId: rule.id, recordRef, to, vars: Object.fromEntries(Object.entries(vars).filter(([, v]) => typeof v === 'string')) as Record<string, string>, moduleRef: m.id, contactRef: isContact ? r.id : null, contactLabel: isContact ? vars.record_title : null })
    if (result.status === 'sent') logActivity({ workspaceId: r.workspaceId, action: 'automation_sent', entity: 'record', moduleId: m.id, recordId: r.id, description: `${rule.channel === 'email' ? 'Email' : 'WhatsApp'} automation "${rule.name}" sent to ${to}` })
    if (result.status === 'failed') toast.warning(`“${rule.name}” was not sent`, result.detail)
  } catch (e) {
    toast.warning(`“${rule.name}” was not sent`, e instanceof Error ? e.message : undefined)
  }
}

let burst: number[] = []
let burstWarned = false

async function onCreated(r: CrmRecord) {
  const now = Date.now()
  burst = [...burst.filter((t) => now - t < BURST_WINDOW_MS), now]
  if (burst.length > BURST_LIMIT) {
    if (!burstWarned) {
      burstWarned = true
      toast.info('Auto-replies paused for bulk changes', 'Many records were created at once, so no automatic emails or WhatsApp messages were sent for them.')
      setTimeout(() => (burstWarned = false), BURST_WINDOW_MS)
    }
    return
  }
  const rules = (await loadRules()).filter((x) => x.trigger === 'record.created' && x.module_ref === r.moduleId)
  if (!rules.length) return
  const m = useModuleStore.getState().modules.find((x) => x.id === r.moduleId)
  if (!m) return
  for (const rule of rules) await run(rule, m, r, r.id)
}

/** Called by form-submission handling: runs the "form submitted" rules for this form (or its module) once per submission. */
export async function runFormRules(form: Form, m: Module, r: CrmRecord, submissionId: string): Promise<number> {
  const rules = (await loadRules()).filter((x) => x.trigger === 'form.submitted' && (x.form_ref ? x.form_ref === form.id : x.module_ref === m.id))
  for (const rule of rules) await run(rule, m, r, `${r.id}:${submissionId}`)
  return rules.length
}

let started = false
export function startIntegrationAutomations() {
  if (started || typeof window === 'undefined') return
  started = true
  onRecordEvent((e) => {
    if (e.type === 'created' && !e.record.deletedAt) void onCreated(e.record)
  })
}
