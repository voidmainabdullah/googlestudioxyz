import { useMemo } from 'react'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useSettingsStore } from '#/stores/settingsStore'
import { logActivity } from '#/stores/activityStore'
import { nowIso, uid } from '#/utils/id'
import { recordTitle } from '#/utils/records'
import type { Association, Ref } from '../types'
import { currentWs, makeCollection, useWsCollection, wsItems } from '../persist'
import { linkedRecords, linkedRefs, planLink, planUnlink, recordRef, sameRef, type LinkPlan } from './engine'

export const useAssociationStore = makeCollection<Association>('associations')

const wsOfRef = (ref: Ref) => (ref.kind === 'record' ? useRecordStore.getState().records.find((r) => r.id === ref.id)?.workspaceId : undefined) ?? currentWs()

/** Link two refs (idempotent). Returns the association. */
export function associate(a: Ref, b: Ref, label?: string): Association | null {
  if (sameRef(a, b)) return null
  const all = wsItems(useAssociationStore)
  const found = all.find((x) => (sameRef(x.a, a) && sameRef(x.b, b)) || (sameRef(x.a, b) && sameRef(x.b, a)))
  if (found) return found
  return useAssociationStore.getState().add({ id: uid('asc'), workspaceId: wsOfRef(a), a, b, label, createdAt: nowIso(), createdBy: useSettingsStore.getState().settings.currentUserId })
}

export function dissociate(a: Ref, b: Ref) {
  useAssociationStore.getState().removeWhere((x) => (sameRef(x.a, a) && sameRef(x.b, b)) || (sameRef(x.a, b) && sameRef(x.b, a)))
}

/** Forget every link of a ref (the object itself was deleted). */
export function dropRef(ref: Ref) {
  useAssociationStore.getState().removeWhere((x) => sameRef(x.a, ref) || sameRef(x.b, ref))
}

/** Make `ref`'s links of one kind equal to `after` (adds the new ones, removes the dropped ones). */
export function syncLinks(ref: Ref, after: Ref[], kind = 'record') {
  const before = linksOf(ref, kind)
  for (const b of before) if (!after.some((x) => sameRef(x, b))) dissociate(ref, b)
  for (const a of after) if (a.kind === kind && !before.some((x) => sameRef(x, a))) associate(ref, a)
}

/** Refs linked to `from`, optionally only of one kind. */
export function linksOf(from: Ref, kind?: string): Ref[] {
  return linkedRefs(wsItems(useAssociationStore), from, kind).map((l) => l.ref)
}

/** Live list of refs linked to `from`. */
export function useLinks(from: Ref | null, kind?: string): Ref[] {
  const all = useWsCollection(useAssociationStore)
  return useMemo(() => (from ? linkedRefs(all, from, kind).map((l) => l.ref) : []), [all, from?.kind, from?.id, kind]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** Ids of objects of `kind` linked to any of `refs`. */
export function useLinkedIds(refs: Ref[], kind: string): Set<string> {
  const all = useWsCollection(useAssociationStore)
  const key = refs.map((r) => `${r.kind}:${r.id}`).join('|')
  return useMemo(() => {
    const out = new Set<string>()
    for (const r of refs) for (const l of linkedRefs(all, r, kind)) out.add(l.ref.id)
    return out
  }, [all, key, kind]) // eslint-disable-line react-hooks/exhaustive-deps
}

function engineInputs() {
  const records = useRecordStore.getState().records
  return { modules: useModuleStore.getState().modules, map: new Map(records.map((r) => [r.id, r])), associations: wsItems(useAssociationStore) }
}

function logLink(sourceId: string, targetId: string, verb: 'Linked' | 'Unlinked') {
  const { modules, map } = engineInputs()
  const s = map.get(sourceId)
  const t = map.get(targetId)
  if (!s || !t) return
  const sm = modules.find((m) => m.id === s.moduleId)
  const tm = modules.find((m) => m.id === t.moduleId)
  if (!sm || !tm) return
  const desc = (a: typeof s, am: typeof sm, b: typeof t, bm: typeof tm) => `${verb} ${bm.singularName ?? bm.name} "${recordTitle(bm, b)}" ${verb === 'Linked' ? 'to' : 'from'} "${recordTitle(am, a)}"`
  logActivity({ workspaceId: s.workspaceId, action: verb === 'Linked' ? 'record_linked' : 'record_unlinked', entity: 'record', moduleId: sm.id, recordId: s.id, description: desc(s, sm, t, tm) })
  logActivity({ workspaceId: t.workspaceId, action: verb === 'Linked' ? 'record_linked' : 'record_unlinked', entity: 'record', moduleId: tm.id, recordId: t.id, description: desc(t, tm, s, sm) })
}

/** Link two CRM records, reusing a relationship field when one fits (so views and formulas see it), else an association. */
export function linkRecords(sourceId: string, targetId: string): { ok: boolean; plan: LinkPlan; message?: string } {
  const { modules, map, associations } = engineInputs()
  const s = map.get(sourceId)
  const t = map.get(targetId)
  if (!s || !t) return { ok: false, plan: { type: 'noop' }, message: 'Record not found' }
  const plan = planLink(s, t, modules, map, associations)
  if (plan.type === 'noop') return { ok: true, plan }
  if (plan.type === 'field') {
    const res = useRecordStore.getState().update(plan.recordId, { [plan.fieldId]: plan.value }, { validate: false })
    if (!res?.record) {
      // a stage rule refused the field write: keep the link anyway as an association
      associate(recordRef(sourceId), recordRef(targetId))
      logLink(sourceId, targetId, 'Linked')
      return { ok: true, plan: { type: 'association' } }
    }
  } else associate(recordRef(sourceId), recordRef(targetId))
  logLink(sourceId, targetId, 'Linked')
  return { ok: true, plan }
}

export function unlinkRecords(sourceId: string, targetId: string): boolean {
  const { modules, map, associations } = engineInputs()
  const s = map.get(sourceId)
  const t = map.get(targetId)
  if (!s || !t) return false
  const plan = planUnlink(s, t, modules, map, associations)
  if (plan.type === 'noop') return false
  if (plan.type === 'association') useAssociationStore.getState().remove(plan.id)
  else useRecordStore.getState().update(plan.recordId, { [plan.fieldId]: plan.value }, { validate: false })
  logLink(sourceId, targetId, 'Unlinked')
  return true
}

/** Every live record linked to a record (fields both ways + associations). */
export function recordLinks(recordId: string) {
  const { modules, map, associations } = engineInputs()
  const r = map.get(recordId)
  return r ? linkedRecords(r, modules, map, associations) : []
}
