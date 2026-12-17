import type { Module } from '#/types'
import type { ActionContext, ActionDef, ActionPrefs, ContextKind } from './types'

/**
 * The actions-menu registry. Menus are built from this list, so a new action needs one `registerAction` call and no
 * per-module code. Ids are shared with the record-action handlers (`invoice`, `log-call` ...) so a module that owns an
 * action registers its handler on the action bus under the same id.
 */
const BUILTIN: ActionDef[] = [
  { id: 'contract', label: 'Contract', icon: 'PenLine', group: 'create', keywords: ['agreement', 'sign'] },
  { id: 'paymentLink', label: 'Payment link', icon: 'Link', group: 'create', keywords: ['pay', 'checkout', 'stripe'] },
  { id: 'quote', label: 'Quote', icon: 'Receipt', group: 'create', keywords: ['estimate', 'proposal'] },
  { id: 'invoice', label: 'Invoice', icon: 'FileSpreadsheet', group: 'create', keywords: ['bill'] },
  { id: 'payment', label: 'Payment tracking', icon: 'Banknote', group: 'create', keywords: ['paid', 'record payment'], kinds: ['invoice', 'deal', 'company', 'contact', 'quote', 'contract', 'record'] },
  { id: 'whatsapp', label: 'WhatsApp message', icon: 'MessageSquare', group: 'create', keywords: ['wa', 'chat'] },
  { id: 'note', label: 'Note', icon: 'NotebookText', group: 'communicate', keywords: ['comment'] },
  { id: 'email', label: 'Email', icon: 'Mail', group: 'communicate', keywords: ['mail', 'send'] },
  { id: 'call', label: 'Call', icon: 'Phone', group: 'communicate', keywords: ['phone', 'dial'] },
  { id: 'task', label: 'Task', icon: 'CheckSquare', group: 'communicate', keywords: ['todo', 'follow up'] },
  { id: 'meeting', label: 'Meeting', icon: 'CalendarCheck', group: 'communicate', keywords: ['schedule', 'zoom', 'meet', 'event'] },
  { id: 'log-sms', label: 'SMS', icon: 'Smartphone', group: 'log', keywords: ['text'] },
  { id: 'log-whatsapp', label: 'WhatsApp', icon: 'MessageSquare', group: 'log' },
  { id: 'log-linkedin', label: 'LinkedIn message', icon: 'Send', group: 'log', keywords: ['inmail'] },
  { id: 'log-call', label: 'Call', icon: 'Phone', group: 'log' },
  { id: 'log-meeting', label: 'Meeting', icon: 'CalendarCheck', group: 'log' },
  { id: 'log-email', label: 'Email', icon: 'Mail', group: 'log' },
  { id: 'log-postal', label: 'Postal mail', icon: 'Inbox', group: 'log', keywords: ['letter', 'post'] },
  { id: 'sequence', label: 'Enroll in sequence', icon: 'Workflow', group: 'engage', keywords: ['cadence', 'drip', 'campaign'], kinds: ['contact', 'company', 'deal', 'record'] },
  { id: 'linkedin', label: 'Engage on LinkedIn', icon: 'Share2', group: 'engage', keywords: ['social', 'connect'], kinds: ['contact', 'company', 'deal', 'record'] },
]

const defs = new Map<string, ActionDef>(BUILTIN.map((d) => [d.id, d]))
const listeners = new Set<() => void>()
let version = 0
const changed = () => {
  version++
  listeners.forEach((l) => l())
}

export const subscribeRegistry = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}
export const registryVersion = () => version

/** Add (or replace, same id) a menu action. Returns a function that removes it again. */
export function registerAction(def: ActionDef): () => void {
  const prev = defs.get(def.id)
  defs.set(def.id, def)
  changed()
  return () => {
    if (defs.get(def.id) !== def) return
    if (prev) defs.set(def.id, prev)
    else defs.delete(def.id)
    changed()
  }
}

export const getAction = (id: string) => defs.get(id)
export const allActions = (): ActionDef[] => [...defs.values()]

/** The actions offered in a context, in registry order. */
export function actionsFor(kind: ContextKind): ActionDef[] {
  return allActions().filter((d) => !d.kinds || d.kinds.includes(kind))
}

/** The context's starting setup: its defaults pinned and first (Contact: call, WhatsApp, email, meeting ...). */
export const DEFAULT_ACTIONS: Record<ContextKind, string[]> = {
  contact: ['call', 'whatsapp', 'email', 'meeting'],
  company: ['call', 'email', 'meeting', 'note'],
  deal: ['quote', 'contract', 'task', 'meeting'],
  invoice: ['paymentLink', 'invoice', 'payment'],
  quote: ['quote', 'invoice', 'email'],
  contract: ['contract', 'email', 'task'],
  document: ['email', 'note', 'task'],
  task: ['task', 'note', 'meeting'],
  meeting: ['meeting', 'note', 'task'],
  ticket: ['email', 'call', 'note', 'task'],
  product: ['quote', 'invoice', 'paymentLink'],
  record: ['note', 'task', 'email', 'call'],
}

const KIND_PATTERNS: [ContextKind, RegExp][] = [
  ['invoice', /invoice|bill(ing)?\b/],
  ['quote', /quote|quotation|estimate/],
  ['contract', /contract|agreement/],
  ['deal', /deal|opportunit|pipeline|sale(s)?\b/],
  ['contact', /contact|people|person|lead|customer|client|student|patient|member|tenant|candidate/],
  ['company', /compan|account|organi[sz]ation|business|vendor|supplier|partner/],
  ['document', /document|file|attachment|asset/],
  ['ticket', /ticket|support|case|issue/],
  ['meeting', /meeting|event|appointment|booking/],
  ['task', /task|todo|to-do/],
  ['product', /product|item|catalog|sku|inventory/],
]

/** Recognise what a module holds from its name (system task modules are tasks). */
export function contextKindFor(module: Pick<Module, 'name' | 'singularName' | 'system'> | undefined): ContextKind {
  if (!module) return 'record'
  if (module.system === 'tasks') return 'task'
  const text = `${module.name} ${module.singularName ?? ''}`.toLowerCase()
  return KIND_PATTERNS.find(([, re]) => re.test(text))?.[0] ?? 'record'
}

export const defaultPrefs = (kind: ContextKind): ActionPrefs => ({ order: DEFAULT_ACTIONS[kind], disabled: [], pinned: DEFAULT_ACTIONS[kind] })

export interface ResolvedAction extends ActionDef {
  enabled: boolean
  pinned: boolean
}

/**
 * The menu for a context and the person's setup: every offered action once, in their order (new actions appended), with
 * enabled / pinned flags. Pinned ones come first.
 */
export function resolveActions(kind: ContextKind, prefs: ActionPrefs | undefined, offered: ActionDef[] = actionsFor(kind)): ResolvedAction[] {
  const p = prefs ?? defaultPrefs(kind)
  const byId = new Map(offered.map((d) => [d.id, d]))
  const ids = [...p.order.filter((id) => byId.has(id)), ...offered.map((d) => d.id).filter((id) => !p.order.includes(id))]
  const list = [...new Set(ids)].map((id) => ({ ...byId.get(id)!, enabled: !p.disabled.includes(id), pinned: p.pinned.includes(id) }))
  return [...list.filter((a) => a.pinned), ...list.filter((a) => !a.pinned)]
}

/** Search over label, group and keywords. */
export function searchActions<T extends ActionDef>(list: T[], q: string): T[] {
  const t = q.trim().toLowerCase()
  if (!t) return list
  return list.filter((a) => [a.label, a.group, a.id, a.hint ?? '', ...(a.keywords ?? [])].some((s) => s.toLowerCase().includes(t)))
}

export const prefsKey = (kind: ContextKind) => `actions.${kind}`

export type { ActionContext }
