import type { CrmRecord, Field, Module } from '#/types'
import { useModuleStore } from '#/stores/moduleStore'
import { useUiStore } from '#/stores/uiStore'
import { logActivity } from '#/stores/activityStore'
import { recordTitle } from '#/utils/records'
import { promptDialog, toast } from '#/utils/toast'
import { contextKindFor, getAction } from './registry'
import type { ActionContext, ActionHandler, ContextKind } from './types'

/**
 * The central action bus. Menus never run an action themselves: they `dispatchAction(id, ctx)`. A module that owns an
 * action (invoices, quotes, tasks, meetings, WhatsApp ...) registers a handler with `registerActionHandler`; until one
 * exists the bus uses a real fallback (a matching module's new-record form with the current record linked, the phone /
 * mail app, a note in the record history, or the page that does it). Only when nothing at all can do it does it say so.
 */
const handlers = new Map<string, ActionHandler[]>()

/** Register a handler for an action id. The newest registration runs first; returning `false` passes to the next one. */
export function registerActionHandler(id: string, handler: ActionHandler): () => void {
  handlers.set(id, [handler, ...(handlers.get(id) ?? [])])
  return () => handlers.set(id, (handlers.get(id) ?? []).filter((h) => h !== handler))
}

export const hasActionHandler = (id: string) => (handlers.get(id)?.length ?? 0) > 0

export type DispatchOutcome = 'handler' | 'module' | 'external' | 'logged' | 'page' | 'unavailable' | 'cancelled'

export interface DispatchOptions {
  /** router navigation (menus pass `useGo()`); without it page fallbacks use location */
  navigate?: (to: string) => void
}

// ---------------------------------------------------------------- fallbacks

/** Which module kind an action creates a record in, when the workspace has one. */
const TARGET: Record<string, { kind?: ContextKind; name?: RegExp }> = {
  contract: { kind: 'contract' },
  quote: { kind: 'quote' },
  invoice: { kind: 'invoice' },
  paymentLink: { name: /payment.?link/ },
  payment: { name: /payment|transaction|receipt/ },
  task: { kind: 'task' },
  meeting: { kind: 'meeting' },
  note: { name: /\bnotes?\b/ },
  sequence: { name: /sequence|cadence|campaign/ },
  whatsapp: { name: /whatsapp|message/ },
}

const LOG_LABEL: Record<string, string> = {
  'log-sms': 'SMS',
  'log-whatsapp': 'WhatsApp message',
  'log-linkedin': 'LinkedIn message',
  'log-call': 'call',
  'log-meeting': 'meeting',
  'log-email': 'email',
  'log-postal': 'postal mail',
  note: 'note',
}

const PAGE: Record<string, string> = { task: '/tasks', meeting: '/calendar', sequence: '/workflows' }

function workspaceModules(ws: string | undefined): Module[] {
  return useModuleStore.getState().modules.filter((m) => (!ws || m.workspaceId === ws) && !m.archived)
}

export function findTargetModule(actionId: string, ctx: ActionContext): Module | undefined {
  const t = TARGET[actionId]
  if (!t) return undefined
  const list = workspaceModules(ctx.workspaceId ?? ctx.module?.workspaceId).filter((m) => m.id !== ctx.module?.id)
  if (actionId === 'task') return list.find((m) => m.system === 'tasks') ?? list.find((m) => contextKindFor(m) === 'task')
  if (t.kind) return list.find((m) => contextKindFor(m) === t.kind)
  return list.find((m) => t.name!.test(`${m.name} ${m.singularName ?? ''}`.toLowerCase()))
}

/** Initial values that link a new record in `target` back to the record the action came from. */
export function linkValues(target: Module, ctx: ActionContext): Record<string, unknown> {
  if (!ctx.record || !ctx.module) return {}
  const out: Record<string, unknown> = {}
  for (const f of target.fields) {
    if (f.type !== 'relationship' || f.relation?.moduleId !== ctx.module.id) continue
    const many = f.relation.cardinality === 'many-to-many' || f.relation.cardinality === 'one-to-many'
    out[f.id] = many ? [ctx.record.id] : ctx.record.id
  }
  return out
}

const firstOf = (m: Module | undefined, r: CrmRecord | undefined, type: Field['type']) => {
  if (!m || !r) return ''
  const f = m.fields.find((x) => x.type === type && typeof r.data[x.id] === 'string' && String(r.data[x.id]).trim())
  return f ? String(r.data[f.id]).trim() : ''
}

function openExternal(url: string) {
  if (typeof window === 'undefined') return
  if (/^(mailto|tel|sms):/.test(url)) window.location.href = url
  else window.open(url, '_blank', 'noopener,noreferrer')
}

const titleOf = (ctx: ActionContext) => ctx.label ?? (ctx.module && ctx.record ? recordTitle(ctx.module, ctx.record) : '')

async function logToHistory(actionId: string, ctx: ActionContext): Promise<DispatchOutcome> {
  const what = LOG_LABEL[actionId] ?? 'activity'
  const ws = ctx.workspaceId ?? ctx.module?.workspaceId
  if (!ws) return 'unavailable'
  const text = await promptDialog({ title: actionId === 'note' ? 'Add a note' : `Log ${what}`, message: titleOf(ctx) ? `Saved to the history of “${titleOf(ctx)}”.` : undefined, label: actionId === 'note' ? 'Note' : 'What happened?', multiline: true, confirmLabel: actionId === 'note' ? 'Add note' : 'Log it' })
  if (!text) return 'cancelled'
  logActivity({ workspaceId: ws, action: actionId === 'note' ? 'note_added' : `logged_${actionId.replace(/^log-/, '')}`, entity: 'record', moduleId: ctx.module?.id, recordId: ctx.record?.id, description: `${actionId === 'note' ? 'Note' : `Logged ${what}`}: ${text}` })
  toast.success(actionId === 'note' ? 'Note added' : `${what[0]!.toUpperCase()}${what.slice(1)} logged`, 'It is in the record history.')
  return 'logged'
}

async function fallback(actionId: string, ctx: ActionContext, opts: DispatchOptions): Promise<DispatchOutcome> {
  const target = findTargetModule(actionId, ctx)
  if (target) {
    useUiStore.getState().startNewRecord(target.id, linkValues(target, ctx))
    return 'module'
  }
  const email = firstOf(ctx.module, ctx.record, 'email')
  const phone = firstOf(ctx.module, ctx.record, 'phone')
  if (actionId === 'email' && email) return openExternal(`mailto:${email}`), 'external'
  if (actionId === 'call' && phone) return openExternal(`tel:${phone}`), 'external'
  if (actionId === 'whatsapp' && phone) return openExternal(`https://wa.me/${phone.replace(/\D/g, '')}`), 'external'
  if (actionId === 'linkedin') return openExternal(`https://www.linkedin.com/search/results/all/?keywords=${encodeURIComponent(titleOf(ctx) || '')}`), 'external'
  if (LOG_LABEL[actionId]) return logToHistory(actionId, ctx)
  const page = PAGE[actionId]
  if (page) {
    if (opts.navigate) opts.navigate(page)
    else if (typeof window !== 'undefined') window.location.assign(page)
    return 'page'
  }
  const def = getAction(actionId)
  const why = actionId === 'email' ? 'This record has no email address.' : actionId === 'call' || actionId === 'whatsapp' ? 'This record has no phone number.' : `Add a module for it (for example "${def?.label ?? actionId}s") to start using it here.`
  toast.info(`${def?.label ?? 'This action'} is coming soon in this workspace`, why)
  return 'unavailable'
}

/** Run an action for a context: registered handlers first, then the fallback chain. */
export async function dispatchAction(id: string, ctx: ActionContext, opts: DispatchOptions = {}): Promise<DispatchOutcome> {
  for (const h of handlers.get(id) ?? []) {
    try {
      const r = await h(ctx)
      if (r !== false) return 'handler'
    } catch (e) {
      toast.error('That action failed', e instanceof Error ? e.message : String(e))
      return 'unavailable'
    }
  }
  return fallback(id, ctx, opts)
}

/** Build the context for a record (kind from its module). */
export function recordContext(module: Module, record?: CrmRecord): ActionContext {
  return { kind: contextKindFor(module), workspaceId: module.workspaceId, module, record, label: record ? recordTitle(module, record) : module.name }
}
