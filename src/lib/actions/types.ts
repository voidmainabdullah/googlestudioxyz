import type { CrmRecord, ID, Module } from '#/types'

/** The menu sections, in display order. */
export type ActionGroupId = 'create' | 'communicate' | 'log' | 'engage'

export const ACTION_GROUPS: { id: ActionGroupId; label: string }[] = [
  { id: 'create', label: 'Create' },
  { id: 'communicate', label: 'Tasks & Communication' },
  { id: 'log', label: 'Log activities' },
  { id: 'engage', label: 'Engagement' },
]

/** What kind of record the menu is opened on; decides defaults and which actions make sense. */
export type ContextKind = 'contact' | 'company' | 'deal' | 'invoice' | 'quote' | 'contract' | 'document' | 'task' | 'meeting' | 'ticket' | 'product' | 'record'

export interface ActionContext {
  kind: ContextKind
  workspaceId?: ID
  module?: Module
  record?: CrmRecord
  /** a title for messages ("Acme Ltd") */
  label?: string
}

export interface ActionDef {
  id: string
  label: string
  /** lucide icon name */
  icon: string
  group: ActionGroupId
  /** extra words the search box matches */
  keywords?: string[]
  hint?: string
  /** contexts it is offered in; absent = everywhere */
  kinds?: ContextKind[]
}

/** Per-context user setup of the menu. */
export interface ActionPrefs {
  /** action ids in the person's order (unknown / new ids are appended in registry order) */
  order: string[]
  disabled: string[]
  pinned: string[]
}

export type ActionHandler = (ctx: ActionContext) => void | boolean | Promise<void | boolean>
