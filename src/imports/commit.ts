import { runEngineBatch } from '#/engine/runtime'
import { batchRows } from '#/files/chunk'
import { canModule, fieldAccess } from '#/genius/permissions/policy'
import { logActivity } from '#/stores/activityStore'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useSettingsStore } from '#/stores/settingsStore'
import { useUserStore } from '#/stores/userStore'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import type { Module } from '#/types'
import { rowErrors, type Plan, type PlanRow } from './plan'

export interface WriteResult {
  record?: { id: string }
  errors?: Record<string, string>
}

/** The two store calls an import makes. Injectable so the commit can be tested without the whole app. */
export interface RecordWriter {
  create(moduleId: string, data: Record<string, unknown>): WriteResult
  update(id: string, patch: Record<string, unknown>): WriteResult | null
}

export const storeWriter: RecordWriter = {
  create: (moduleId, data) => useRecordStore.getState().create(moduleId, data, { validate: true, source: 'import' }),
  update: (id, patch) => useRecordStore.getState().update(id, patch, { validate: true }),
}

export interface FailedRow {
  n: number
  error: string
}

export interface ImportSummary {
  created: number
  updated: number
  skipped: number
  invalid: number
  failed: FailedRow[]
  cancelled: boolean
  /** the whole import was refused (permissions, wrong workspace) and nothing was written */
  blocked?: string
}

export interface CommitOptions {
  source: string
  batchSize?: number
  onProgress?: (done: number, total: number) => void
  isCancelled?: () => boolean
  writer?: RecordWriter
  /** who may write; defaults to the signed-in person's role */
  allowed?: { create: boolean; edit: boolean; fieldEditable?: (fieldId: string) => boolean }
  /** the workspace the person is working in; the module must belong to it */
  workspaceId?: string
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0))

/** The signed-in person's rights on this module, from the same role rules the rest of the app uses. */
export function currentRights(m: Module): NonNullable<CommitOptions['allowed']> {
  const { users, roles } = useUserStore.getState()
  const id = useSettingsStore.getState().settings.currentUserId
  const user = users.find((u) => u.id === id) ?? users[0]
  const role = roles.find((r) => r.id === user?.roleId)
  return { create: canModule(role, m, 'create'), edit: canModule(role, m, 'edit'), fieldEditable: (fid) => { const f = m.fields.find((x) => x.id === fid); return !f || fieldAccess(role, f) === 'edit' } }
}

/**
 * Write a plan. Only rows planned as create or update are written; skipped and invalid rows are never touched. Rows are
 * written in batches (one engine recalculation per batch, a pause between batches so the page stays responsive and shows
 * progress). Every write goes through the record store with validation on, so a row the store refuses is reported, not lost.
 */
export async function commitPlan(m: Module, plan: Plan, o: CommitOptions): Promise<ImportSummary> {
  const counts = plan.counts
  const summary: ImportSummary = { created: 0, updated: 0, skipped: counts.skip, invalid: counts.invalid, failed: [], cancelled: false }
  const workspace = o.workspaceId ?? useWorkspaceStore.getState().currentId
  if (m.workspaceId !== workspace) return { ...summary, blocked: 'This module is not in the workspace you are working in. Switch to its workspace and try again.' }
  const live = useModuleStore.getState().modules.find((x) => x.id === m.id)
  if (!live || live.archived) return { ...summary, blocked: 'This module no longer exists.' }
  const rights = o.allowed ?? currentRights(m)
  const todo = plan.rows.filter((r) => r.outcome === 'create' || r.outcome === 'update')
  if (todo.some((r) => r.outcome === 'create') && !rights.create) return { ...summary, blocked: `Your role cannot create records in “${m.name}”.` }
  if (todo.some((r) => r.outcome === 'update') && !rights.edit) return { ...summary, blocked: `Your role cannot edit records in “${m.name}”.` }
  const locked = new Set<string>()
  if (rights.fieldEditable) {
    for (const r of todo) for (const k of Object.keys(r.outcome === 'update' ? (r.patch ?? {}) : r.data)) if (!rights.fieldEditable(k)) locked.add(k)
  }
  if (locked.size) return { ...summary, blocked: `Your role cannot edit ${[...locked].map((id) => `“${m.fields.find((f) => f.id === id)?.label ?? id}”`).join(', ')}. Remove ${locked.size === 1 ? 'that column' : 'those columns'} from the mapping.` }

  const writer = o.writer ?? storeWriter
  const batches = batchRows<PlanRow>(todo, o.batchSize ?? 100)
  let done = 0
  o.onProgress?.(0, todo.length)
  for (const batch of batches) {
    if (o.isCancelled?.()) {
      summary.cancelled = true
      break
    }
    runEngineBatch(() => {
      for (const r of batch) {
        try {
          const res = r.outcome === 'create' ? writer.create(m.id, r.data) : writer.update(r.match!.recordId, r.patch ?? {})
          if (res?.record) {
            if (r.outcome === 'create') summary.created++
            else summary.updated++
          } else summary.failed.push({ n: r.n, error: res?.errors ? Object.values(res.errors).join('; ') : 'The record could not be saved.' })
        } catch (e) {
          summary.failed.push({ n: r.n, error: e instanceof Error ? e.message : 'The record could not be saved.' })
        }
      }
    })
    done += batch.length
    o.onProgress?.(done, todo.length)
    await tick()
  }
  const failedNote = summary.failed.length ? `, ${summary.failed.length} failed` : ''
  logActivity({
    workspaceId: m.workspaceId,
    action: 'records_imported',
    entity: 'module',
    moduleId: m.id,
    description: `Imported into ${m.name} from ${o.source}: ${summary.created} created, ${summary.updated} merged, ${summary.skipped} skipped, ${summary.invalid} invalid${failedNote}`,
  })
  return summary
}

/** A CSV-ready list of what was not imported and why: invalid rows, rows that failed on write. */
export function problemRows(plan: Plan, summary: ImportSummary | null): { n: number; reason: string }[] {
  const out = plan.rows.filter((r) => r.outcome === 'invalid').map((r) => ({ n: r.n, reason: rowErrors(r).join('; ') }))
  for (const f of summary?.failed ?? []) out.push({ n: f.n, reason: f.error })
  return out.sort((a, b) => a.n - b.n)
}
