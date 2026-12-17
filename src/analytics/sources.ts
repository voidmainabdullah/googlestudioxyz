import type { CrmRecord, Field, Module } from '#/types'

/**
 * Finds the CRM data each analytics widget reads, in the person's real workspace. Modules are recognised by name
 * (Deals, Contacts, Invoices, Tickets…) and fields by type plus label, so a workspace built from a template, by Studio or
 * by hand is read the same way. When a source is not there the widget says which module it needs; it never fills in numbers.
 */

export interface Option {
  id: string
  label: string
}

const CHOICE = new Set(['dropdown', 'radio'])
const named = (m: Module, re: RegExp) => re.test(m.name) || (!!m.singularName && re.test(m.singularName))

export function findModule(modules: Module[], patterns: RegExp[], exclude?: RegExp): Module | undefined {
  const pool = modules.filter((m) => !m.archived && !m.system && !(exclude && named(m, exclude)))
  for (const re of patterns) {
    const hit = pool.find((m) => named(m, re))
    if (hit) return hit
  }
  return undefined
}

export function choiceFields(m: Module): Field[] {
  return m.fields.filter((f) => CHOICE.has(f.type) && f.options?.length)
}

/** the choice field whose options match `want` (best: label also matches `label`) */
export function choiceField(m: Module, label?: RegExp, want?: RegExp): Field | undefined {
  const all = choiceFields(m)
  const withWant = want ? all.filter((f) => f.options!.some((o) => want.test(o.label))) : all
  return (label && withWant.find((f) => label.test(f.label))) ?? withWant[0] ?? (label ? all.find((f) => label.test(f.label)) : undefined)
}

/** ids and lowercase labels of the options matching `re` (stored values can be either) */
export function optionKeys(f: Field | undefined, re: RegExp, not?: RegExp): Set<string> {
  const out = new Set<string>()
  for (const o of f?.options ?? []) {
    if (re.test(o.label) && !(not && not.test(o.label))) {
      out.add(o.id)
      out.add(o.label.toLowerCase())
    }
  }
  return out
}

export function moneyField(m: Module, pattern = /amount|value|total|price|revenue|paid/i): Field | undefined {
  const cur = m.fields.filter((f) => f.type === 'currency')
  const num = m.fields.filter((f) => f.type === 'number')
  return cur.find((f) => pattern.test(f.label)) ?? cur[0] ?? num.find((f) => pattern.test(f.label))
}

export function dateField(m: Module, pattern: RegExp): Field | undefined {
  return m.fields.find((f) => (f.type === 'date' || f.type === 'datetime') && pattern.test(f.label))
}

export const raw = (r: CrmRecord, f: Field | undefined): unknown => (f ? r.data[f.id] : undefined)

export function num(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0
  if (typeof v === 'string') {
    const n = Number(v.replace(/[,\s$€£%]/g, ''))
    return Number.isFinite(n) ? n : 0
  }
  return 0
}

export function dateOf(v: unknown): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v
  if (typeof v !== 'string' || !v) return null
  const d = new Date(v.length === 10 ? `${v}T00:00:00` : v)
  return Number.isNaN(d.getTime()) ? null : d
}

export function hasOption(v: unknown, keys: Set<string>): boolean {
  if (v === null || v === undefined || v === '') return false
  if (Array.isArray(v)) return v.some((x) => hasOption(x, keys))
  const s = String(v)
  return keys.has(s) || keys.has(s.toLowerCase())
}

/** the option a stored choice value is (by id or label) */
export function optionOf(f: Field | undefined, v: unknown): Option | undefined {
  if (!f || v === null || v === undefined || v === '') return undefined
  const s = String(Array.isArray(v) ? v[0] : v)
  return f.options?.find((o) => o.id === s || o.label.toLowerCase() === s.toLowerCase())
}

// ---- named sources -------------------------------------------------------------------------------------------------

export interface DealsSource {
  module: Module
  amount?: Field
  stage?: Field
  won: Set<string>
  lost: Set<string>
  close?: Field
  probability?: Field
}

const WON = /\bwon\b|closed[\s-]*won|\bwin\b/i
const LOST = /\blost\b|closed[\s-]*lost|\bdisqualified\b/i

export function dealsSource(modules: Module[]): DealsSource | undefined {
  const byName = findModule(modules, [/^deals?$/i, /deal|opportunit/i])
  const module = byName ?? modules.find((m) => !m.archived && !m.system && choiceFields(m).some((f) => f.options!.some((o) => WON.test(o.label)) && f.options!.some((o) => LOST.test(o.label))))
  if (!module) return undefined
  const stage = choiceField(module, /stage|status|pipeline/i, WON)
  return {
    module,
    stage,
    amount: moneyField(module),
    won: optionKeys(stage, WON),
    lost: optionKeys(stage, LOST),
    close: dateField(module, /close|won|signed/i),
    probability: module.fields.find((f) => f.type === 'percentage' && /probab|likel|chance/i.test(f.label)),
  }
}

export interface StatusSource {
  module: Module
  status?: Field
  amount?: Field
  due?: Field
  priority?: Field
}

export function statusSource(modules: Module[], patterns: RegExp[], exclude?: RegExp, statusWant?: RegExp): StatusSource | undefined {
  const module = findModule(modules, patterns, exclude)
  if (!module) return undefined
  return {
    module,
    status: choiceField(module, /status|state|stage/i, statusWant),
    amount: moneyField(module),
    due: dateField(module, /due|deadline|expir/i),
    priority: choiceField(module, /priority|severity|urgency/i),
  }
}

export const invoicesSource = (modules: Module[]) => statusSource(modules, [/^invoices?$/i, /invoice/i], undefined, /paid|overdue|unpaid|sent/i)
export const paymentsSource = (modules: Module[]) => statusSource(modules, [/^payments?$/i, /payment|transaction|charge/i], /link|method|plan|term/i, /paid|succe|fail|complete|pending/i)
export const ticketsSource = (modules: Module[]) => statusSource(modules, [/^tickets?$/i, /ticket|support|helpdesk|case/i], undefined, /open|resolv|closed|pending|progress/i)

export const PAID = /\bpaid\b|succe|complete|captured|settled/i
export const NOT_PAID = /unpaid|not paid|partial/i
export const OVERDUE = /overdue|late/i
export const FAILED = /fail|declin|refund|cancel|void/i
export const RESOLVED = /resolv|closed|done|solved|complete/i
export const HIGH = /high|urgent|critical|p1|blocker/i
export const CONVERTED = /convert|\bwon\b|customer/i

export const contactsSource = (modules: Module[]) => findModule(modules, [/^contacts?$/i, /contact/i, /people|person/i])
export const companiesSource = (modules: Module[]) => findModule(modules, [/^compan(y|ies)$/i, /compan/i, /organi[sz]ation|^accounts?$/i])
export const leadsSource = (modules: Module[]) => statusSource(modules, [/^leads?$/i, /lead|prospect/i], undefined, CONVERTED)

export interface ChannelSource {
  module: Module
  type?: Field
}

const COMM = [/activit/i, /communicat|interaction|touchpoint/i, /e-?mails?$/i, /\bcalls?\b/i, /meetings?/i, /messages?|whatsapp|sms|chat/i]

/** every module that logs a conversation (activities, emails, calls, meetings, messages), with its channel field when it has one */
export function communicationSources(modules: Module[]): ChannelSource[] {
  const pool = modules.filter((m) => !m.archived && !m.system && COMM.some((re) => named(m, re)) && !/template|campaign|sequence/i.test(m.name))
  return pool.map((m) => ({ module: m, type: choiceField(m, /type|channel|kind|medium/i) }))
}

/** user fields of a module (owner, assigned to…), used for "only mine" */
export const userFields = (m: Module): Field[] => m.fields.filter((f) => f.type === 'user')

export function isMine(m: Module, r: CrmRecord, userId: string | undefined): boolean {
  if (!userId) return false
  if (r.createdBy === userId) return true
  return userFields(m).some((f) => {
    const v = r.data[f.id]
    return v === userId || (Array.isArray(v) && v.includes(userId))
  })
}
