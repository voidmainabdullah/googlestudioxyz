import type { CrmRecord, FileMeta, Module } from '#/types'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { planDelete } from '#/genius/permissions/deletePolicy'
import { toast } from '#/utils/toast'
import { protect, undoToast, type ProtectOutcome } from './guard'
import type { ImpactLine } from './confirmStore'

/**
 * Record-level protection helpers built on `protect`: soft delete with undo, restore, permanent delete with the extra
 * confirmation, guarded bulk edit and export. Any module can import these instead of calling the record store directly.
 */
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function money(n: number, currency = 'USD') {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 }).format(n)
  } catch {
    return n.toFixed(0)
  }
}

/** Impact summary of a set of records: counts per module, linked records that follow, totals of money fields, files. */
export function recordImpact(ids: string[], opts: { permanent?: boolean; modules?: Module[]; records?: CrmRecord[] } = {}): ImpactLine[] {
  const modules = opts.modules ?? useModuleStore.getState().modules
  const records = opts.records ?? useRecordStore.getState().records
  const byId = new Map(records.map((r) => [r.id, r]))
  const lines: ImpactLine[] = []
  const perModule = new Map<string, CrmRecord[]>()
  for (const id of ids) {
    const r = byId.get(id)
    if (!r) continue
    perModule.set(r.moduleId, [...(perModule.get(r.moduleId) ?? []), r])
  }
  for (const [mid, list] of perModule) {
    const m = modules.find((x) => x.id === mid)
    lines.push({ label: m?.name ?? 'Records', value: plural(list.length, 'record') })
    for (const f of m?.fields.filter((x) => x.type === 'currency') ?? []) {
      const total = list.reduce((n, r) => n + (Number(r.data[f.id]) || 0), 0)
      if (total) lines.push({ label: `Total ${f.label.toLowerCase()}`, value: money(total, f.currency), tone: 'warning' })
    }
  }
  if (!opts.permanent) {
    const plan = planDelete(ids, modules, records)
    const extra = plan.remove.length - ids.filter((id) => byId.get(id) && !byId.get(id)!.deletedAt).length
    if (extra > 0) lines.push({ label: 'Linked records that follow (cascade)', value: String(extra), tone: 'warning' })
    if (plan.clear.length) lines.push({ label: 'Links that will be cleared', value: String(plan.clear.length) })
    if (plan.blocked.length) lines.push({ label: 'Blocked by linked records', value: String(plan.blocked.length), tone: 'danger' })
  } else {
    const files = ids.reduce((n, id) => {
      const r = byId.get(id)
      if (!r) return n
      const inData = Object.values(r.data).flatMap((v) => (Array.isArray(v) ? v.filter((x): x is FileMeta => !!x && typeof x === 'object' && 'size' in x) : []))
      return n + (r.attachments?.length ?? 0) + inData.length
    }, 0)
    if (files) lines.push({ label: 'Files removed with them', value: String(files), tone: 'danger' })
    lines.push({ label: 'Recoverable afterwards', value: 'No', tone: 'danger' })
  }
  return lines
}

const moduleOf = (ids: string[]): Module | undefined => {
  const recs = useRecordStore.getState().records
  const first = recs.find((r) => r.id === ids[0])
  const mids = new Set(ids.map((id) => recs.find((r) => r.id === id)?.moduleId))
  return mids.size === 1 && first ? useModuleStore.getState().modules.find((m) => m.id === first.moduleId) : undefined
}

/**
 * Moves records to the trash. One record: no question, an Undo toast. Several: the sensitive confirmation with impact
 * summary first. Undo restores everything that went (cascades included) and puts cleared links back.
 */
export async function softDeleteRecords(ids: string[], opts: { label?: string } = {}): Promise<ProtectOutcome<{ removed: number }>> {
  if (!ids.length) return { ok: false, reason: 'cancelled' }
  const module = moduleOf(ids)
  const what = opts.label ?? (module ? (ids.length === 1 ? module.singularName || 'record' : module.name.toLowerCase()) : 'records')
  const out = await protect(
    { action: 'delete', count: ids.length, module, title: `Move ${ids.length === 1 ? `this ${what}` : `${ids.length} ${what}`} to the trash?`, confirmLabel: 'Move to trash', impact: ids.length > 1 ? recordImpact(ids) : undefined, summary: `Moved ${plural(ids.length, 'record')}${module ? ` in ${module.name}` : ''} to the trash` },
    () => {
      const rs = useRecordStore.getState()
      const before = rs.records
      const plan = planDelete(ids, useModuleStore.getState().modules, before)
      const cleared = plan.clear.map((c) => ({ ...c, previous: before.find((r) => r.id === c.recordId)?.data[c.fieldId] }))
      const going = plan.remove.filter((id) => !before.find((r) => r.id === id)?.deletedAt)
      const r = rs.softDelete(ids)
      if (!r.ok) throw new Error(r.message ?? 'These records could not be deleted.')
      const undo = () => {
        const store = useRecordStore.getState()
        store.restore(going)
        for (const c of cleared) store.update(c.recordId, { [c.fieldId]: c.previous }, { validate: false })
        toast.info('Restored', plural(going.length, 'record'))
      }
      undoToast(r.removed > ids.length ? `Moved ${r.removed} records to trash (linked records followed)` : 'Moved to trash', undo, 'Restore it from the Trash filter at any time.')
      return { removed: r.removed }
    },
  )
  return out
}

export function restoreRecords(ids: string[]) {
  if (!ids.length) return
  useRecordStore.getState().restore(ids)
  undoToast(ids.length === 1 ? 'Restored' : `Restored ${ids.length} records`, () => void useRecordStore.getState().softDelete(ids))
}

/** Permanent delete: always the full confirmation (impact, "I understand", typed DELETE); audited and admins notified. */
export async function purgeRecords(ids: string[]): Promise<ProtectOutcome<void>> {
  if (!ids.length) return { ok: false, reason: 'cancelled' }
  const module = moduleOf(ids)
  return protect(
    { action: 'permanent_delete', count: ids.length, module, title: `Permanently delete ${plural(ids.length, 'record')}?`, confirmLabel: 'Delete forever', impact: recordImpact(ids, { permanent: true }), summary: `Permanently deleted ${plural(ids.length, 'record')}${module ? ` in ${module.name}` : ''}` },
    () => {
      useRecordStore.getState().purge(ids)
      toast.success('Deleted permanently')
    },
  )
}

/** Bulk edit: routine below the threshold, confirmed above it, audited when it changes more than one record. Undo puts every old value back. */
export async function bulkEditRecords(ids: string[], patch: Record<string, unknown>): Promise<ProtectOutcome<{ updated: number; failed: number }>> {
  const module = moduleOf(ids)
  const labels = Object.keys(patch).map((k) => module?.fields.find((f) => f.id === k)?.label ?? k).join(', ')
  return protect(
    { action: 'bulk_edit', count: ids.length, module, title: `Change ${labels} on ${plural(ids.length, 'record')}?`, confirmLabel: 'Apply changes', impact: recordImpact(ids).filter((l) => !/cascade|cleared|Blocked/.test(l.label)), summary: `Bulk edited ${labels} on ${plural(ids.length, 'record')}` },
    () => {
      const rs = useRecordStore.getState()
      const previous = new Map(ids.map((id) => [id, Object.fromEntries(Object.keys(patch).map((k) => [k, rs.records.find((r) => r.id === id)?.data[k]]))]))
      let failed = 0
      for (const id of ids) if (rs.update(id, patch, { validate: true })?.errors) failed++
      if (ids.length - failed > 0) undoToast(`Updated ${plural(ids.length - failed, 'record')}`, () => { for (const [id, prev] of previous) useRecordStore.getState().update(id, prev, { validate: false }) }, failed ? `${failed} skipped: they failed validation.` : undefined)
      return { updated: ids.length - failed, failed }
    },
  )
}

/** Export gate: small exports run at once; large ones are confirmed and audited. */
export function guardExport<T>(rows: number, run: () => T | Promise<T>, opts: { module?: Module; what?: string } = {}) {
  return protect({ action: 'export', count: rows, module: opts.module, title: `Export ${plural(rows, 'record')}?`, confirmLabel: 'Export', impact: [{ label: opts.what ?? opts.module?.name ?? 'Records', value: String(rows) }, { label: 'Leaves the CRM as a file', value: 'Yes', tone: 'warning' }], summary: `Exported ${plural(rows, 'record')}${opts.module ? ` from ${opts.module.name}` : ''}` }, run)
}
