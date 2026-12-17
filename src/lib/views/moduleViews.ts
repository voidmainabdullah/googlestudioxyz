import type { FieldType, Module, ViewType } from '#/types'
import { contextKindFor, type ContextKind } from '#/lib/actions'

/** The views that suit each kind of record, in the "+ View" menu's order. */
const BY_KIND: Record<ContextKind, ViewType[]> = {
  deal: ['kanban', 'table', 'list', 'card', 'calendar', 'timeline', 'dashboard', 'activity', 'team'],
  contact: ['table', 'list', 'card', 'gallery', 'kanban', 'map', 'dashboard', 'activity', 'team'],
  company: ['table', 'list', 'card', 'gallery', 'kanban', 'map', 'dashboard', 'activity', 'team'],
  document: ['gallery', 'list', 'table', 'card', 'activity'],
  invoice: ['table', 'list', 'kanban', 'calendar', 'dashboard', 'activity'],
  quote: ['table', 'list', 'kanban', 'calendar', 'dashboard', 'activity'],
  contract: ['table', 'list', 'kanban', 'calendar', 'timeline', 'activity'],
  task: ['kanban', 'list', 'table', 'calendar', 'timeline', 'lanes', 'workload', 'team', 'activity'],
  meeting: ['calendar', 'list', 'table', 'card', 'activity', 'team'],
  ticket: ['kanban', 'table', 'list', 'calendar', 'dashboard', 'activity', 'team'],
  product: ['gallery', 'card', 'table', 'list', 'dashboard', 'activity'],
  record: ['table', 'list', 'kanban', 'calendar', 'timeline', 'lanes', 'workload', 'mindmap', 'map', 'gallery', 'card', 'dashboard', 'activity', 'team'],
}

const has = (m: Module, types: FieldType[]) => m.fields.some((f) => types.includes(f.type))

/** Views that can't show anything without a certain kind of field. */
const NEEDS: Partial<Record<ViewType, (m: Module) => boolean>> = {
  kanban: (m) => has(m, ['dropdown', 'radio']),
  calendar: (m) => has(m, ['date', 'datetime']),
  timeline: (m) => has(m, ['date', 'datetime']),
  lanes: (m) => has(m, ['date', 'datetime']),
  workload: (m) => has(m, ['date', 'datetime']) && has(m, ['user']),
  team: (m) => has(m, ['user']),
  map: (m) => has(m, ['address']) || m.fields.some((f) => /lat|location|geo/i.test(`${f.name} ${f.label}`)),
  gallery: (m) => has(m, ['image', 'file', 'document', 'website']),
}

/**
 * The view types worth offering for a module: those that suit what it holds (Deals lead with a board, Documents with a
 * gallery), minus any its fields can't fill. Table and List are always there.
 */
export function relevantViewTypes(module: Module): ViewType[] {
  const list = BY_KIND[contextKindFor(module)].filter((t) => NEEDS[t]?.(module) ?? true)
  for (const t of ['table', 'list'] as ViewType[]) if (!list.includes(t)) list.push(t)
  return list
}
