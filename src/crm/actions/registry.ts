import { useSyncExternalStore } from 'react'
import type { CrmRecord, Module } from '#/types'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import type { ModuleRole, Ref } from '../types'
import { roleOfModule } from '../relations/roles'
import { openCrmDialog } from './dialogs'
import { contactChannels, openExternal } from './channels'

/**
 * Contextual record actions: a registry any menu can read and run. Every action receives the record it was started from and
 * links whatever it creates to that record automatically.
 *
 *   import { listRecordActions, runRecordAction, registerRecordAction } from '#/crm/actions/registry'
 *   runRecordAction('invoice', { recordId })          // opens the invoice editor, linked to the record
 *   registerRecordAction({ id: 'meeting', ... })      // replaces the built-in handler (same id) or adds a new one
 */
export type ActionGroup = 'create' | 'communicate' | 'log' | 'engage' | 'link'

export interface RecordActionContext {
  record: CrmRecord
  module: Module
  role: ModuleRole
  /** the ref every created object is linked to */
  ref: Ref
}

export interface RecordAction {
  id: string
  label: string
  icon: string
  group: ActionGroup
  /** short help line shown in menus */
  hint?: string
  available?: (ctx: RecordActionContext) => boolean
  run: (ctx: RecordActionContext) => void
}

const actions = new Map<string, RecordAction>()
const listeners = new Set<() => void>()
let version = 0
const changed = () => {
  version++
  listeners.forEach((l) => l())
}

export function registerRecordAction(a: RecordAction): () => void {
  const prev = actions.get(a.id)
  actions.set(a.id, a)
  changed()
  return () => {
    if (actions.get(a.id) !== a) return
    if (prev) actions.set(a.id, prev)
    else actions.delete(a.id)
    changed()
  }
}

export function contextFor(input: { recordId: string } | CrmRecord): RecordActionContext | null {
  const record = 'data' in input ? input : useRecordStore.getState().records.find((r) => r.id === input.recordId)
  const module = record && useModuleStore.getState().modules.find((m) => m.id === record.moduleId)
  if (!record || !module) return null
  return { record, module, role: roleOfModule(module), ref: { kind: 'record', id: record.id } }
}

export function listRecordActions(input?: { recordId: string } | CrmRecord): RecordAction[] {
  const ctx = input ? contextFor(input) : null
  return [...actions.values()].filter((a) => !ctx || !a.available || a.available(ctx))
}

export function runRecordAction(id: string, input: { recordId: string } | CrmRecord): boolean {
  const a = actions.get(id)
  const ctx = contextFor(input)
  if (!a || !ctx || (a.available && !a.available(ctx))) return false
  a.run(ctx)
  return true
}

/** Re-renders when actions are registered or replaced. */
export function useRecordActions(record: CrmRecord | undefined): RecordAction[] {
  useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => version, () => version)
  return record ? listRecordActions(record) : []
}

/** Per-role defaults for a quick action bar (ids, in order). */
export const DEFAULT_QUICK: Record<ModuleRole, string[]> = {
  contact: ['call', 'email', 'whatsapp', 'meeting', 'note', 'task'],
  company: ['call', 'email', 'meeting', 'note', 'task', 'invoice'],
  deal: ['quote', 'contract', 'task', 'meeting', 'note', 'invoice'],
  none: ['note', 'task', 'email', 'call'],
}

// ---- built-in actions ----

const links = (c: RecordActionContext) => [c.ref]

function communicate(kind: 'call' | 'email' | 'whatsapp' | 'sms', c: RecordActionContext) {
  const ch = contactChannels(c.module, c.record)
  if (kind === 'call' && ch.phone) openExternal(`tel:${ch.phone}`)
  if (kind === 'sms' && ch.phone) openExternal(`sms:${ch.phone}`)
  if (kind === 'email' && ch.email) openExternal(`mailto:${ch.email}`)
  if (kind === 'whatsapp' && ch.phone) openExternal(`https://wa.me/${ch.phone.replace(/\D/g, '')}`)
  openCrmDialog({ type: 'engagement', kind, links: links(c) })
}

const BUILTIN: RecordAction[] = [
  { id: 'call', label: 'Call', icon: 'Phone', group: 'communicate', hint: 'Dial and log the call', run: (c) => communicate('call', c) },
  { id: 'email', label: 'Email', icon: 'Mail', group: 'communicate', hint: 'Write in your mail app and log it', run: (c) => communicate('email', c) },
  { id: 'whatsapp', label: 'WhatsApp', icon: 'MessageSquare', group: 'communicate', hint: 'Open WhatsApp and log the message', run: (c) => communicate('whatsapp', c) },
  { id: 'meeting', label: 'Meeting', icon: 'CalendarCheck', group: 'communicate', hint: 'Schedule a meeting', run: (c) => openCrmDialog({ type: 'engagement', kind: 'meeting', scheduled: true, links: links(c) }) },
  { id: 'note', label: 'Note', icon: 'NotebookText', group: 'communicate', run: (c) => openCrmDialog({ type: 'engagement', kind: 'note', links: links(c) }) },
  { id: 'task', label: 'Task', icon: 'CheckSquare', group: 'communicate', run: (c) => openCrmDialog({ type: 'task', links: links(c) }) },
  { id: 'invoice', label: 'Invoice', icon: 'FileSpreadsheet', group: 'create', run: (c) => openCrmDialog({ type: 'invoice', links: links(c) }) },
  { id: 'quote', label: 'Quote', icon: 'Receipt', group: 'create', run: (c) => openCrmDialog({ type: 'quote', links: links(c) }) },
  { id: 'contract', label: 'Contract', icon: 'PenLine', group: 'create', run: (c) => openCrmDialog({ type: 'contract', links: links(c) }) },
  { id: 'paymentLink', label: 'Payment link', icon: 'Link', group: 'create', run: (c) => openCrmDialog({ type: 'paymentLink', links: links(c) }) },
  { id: 'payment', label: 'Record payment', icon: 'Banknote', group: 'create', hint: 'Payment tracking', run: (c) => openCrmDialog({ type: 'payment', links: links(c) }) },
  { id: 'product', label: 'Product', icon: 'Package', group: 'create', hint: 'Link or create a product', run: (c) => openCrmDialog({ type: 'product', links: links(c) }) },
  { id: 'document', label: 'Document', icon: 'Upload', group: 'create', hint: 'Upload and link files', run: (c) => openCrmDialog({ type: 'document', links: links(c) }) },
  { id: 'log-sms', label: 'Log SMS', icon: 'Smartphone', group: 'log', run: (c) => openCrmDialog({ type: 'engagement', kind: 'sms', links: links(c) }) },
  { id: 'log-whatsapp', label: 'Log WhatsApp', icon: 'MessageSquare', group: 'log', run: (c) => openCrmDialog({ type: 'engagement', kind: 'whatsapp', links: links(c) }) },
  { id: 'log-linkedin', label: 'Log LinkedIn message', icon: 'Send', group: 'log', run: (c) => openCrmDialog({ type: 'engagement', kind: 'linkedin', links: links(c) }) },
  { id: 'log-call', label: 'Log call', icon: 'Phone', group: 'log', run: (c) => openCrmDialog({ type: 'engagement', kind: 'call', links: links(c) }) },
  { id: 'log-meeting', label: 'Log meeting', icon: 'CalendarCheck', group: 'log', run: (c) => openCrmDialog({ type: 'engagement', kind: 'meeting', links: links(c) }) },
  { id: 'log-email', label: 'Log email', icon: 'Mail', group: 'log', run: (c) => openCrmDialog({ type: 'engagement', kind: 'email', links: links(c) }) },
  { id: 'log-postal', label: 'Log postal mail', icon: 'Inbox', group: 'log', run: (c) => openCrmDialog({ type: 'engagement', kind: 'postal', links: links(c) }) },
  { id: 'link-record', label: 'Link a record', icon: 'Link2', group: 'link', hint: 'Connect an existing contact, company or deal', run: (c) => openCrmDialog({ type: 'linkRecord', recordId: c.record.id }) },
]
for (const a of BUILTIN) actions.set(a.id, a)
