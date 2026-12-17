import type { ID } from '#/types'
import { useModuleStore } from '#/stores/moduleStore'
import { logActivity } from '#/stores/activityStore'
import { undoToast } from '#/lib/protection'
import { cleanLabel } from './inlineEdit'

export type RenameResult = { ok: true; changed: boolean } | { ok: false; message: string }

const moduleAndField = (moduleId: ID, fieldId: string) => {
  const m = useModuleStore.getState().modules.find((x) => x.id === moduleId)
  return { m, f: m?.fields.find((x) => x.id === fieldId) }
}

/**
 * Rename a field in place: only the label changes (the id, which records, formulas and rules point at, stays). Any non-empty
 * text is accepted. Goes through the module store's field update, is logged in the activity history and can be undone.
 */
export function renameField(moduleId: ID, fieldId: string, raw: string, opts: { quiet?: boolean } = {}): RenameResult {
  const label = cleanLabel(raw)
  if (!label) return { ok: false, message: 'A field needs a name' }
  const { m, f } = moduleAndField(moduleId, fieldId)
  if (!m || !f) return { ok: false, message: 'This field no longer exists' }
  if (f.label === label) return { ok: true, changed: false }
  const before = f.label
  useModuleStore.getState().updateField(moduleId, fieldId, { label })
  logActivity({ workspaceId: m.workspaceId, action: 'field_updated', entity: 'field', moduleId, description: `Renamed field "${before}" to "${label}" in ${m.name}` })
  if (!opts.quiet) undoToast(`Renamed “${before}” to “${label}”`, () => renameField(moduleId, fieldId, before, { quiet: true }))
  return { ok: true, changed: true }
}

/** Rename one dropdown / radio option in place: the option id that records store stays, only its label changes. */
export function renameOption(moduleId: ID, fieldId: string, optionId: string, raw: string, opts: { quiet?: boolean } = {}): RenameResult {
  const label = cleanLabel(raw)
  if (!label) return { ok: false, message: 'An option needs a name' }
  const { m, f } = moduleAndField(moduleId, fieldId)
  const o = f?.options?.find((x) => x.id === optionId)
  if (!m || !f || !o) return { ok: false, message: 'This option no longer exists' }
  if (o.label === label) return { ok: true, changed: false }
  const before = o.label
  useModuleStore.getState().updateField(moduleId, fieldId, { options: f.options!.map((x) => (x.id === optionId ? { ...x, label } : x)) })
  logActivity({ workspaceId: m.workspaceId, action: 'field_updated', entity: 'field', moduleId, description: `Renamed option "${before}" to "${label}" in ${m.name} › ${f.label}` })
  if (!opts.quiet) undoToast(`Renamed option “${before}” to “${label}”`, () => renameOption(moduleId, fieldId, optionId, before, { quiet: true }))
  return { ok: true, changed: true }
}
