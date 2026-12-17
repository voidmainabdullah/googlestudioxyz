import { useMemo } from 'react'
import type { CrmRecord } from '#/types'
import { useAllModules } from '#/hooks/useData'
import { useRecordStore } from '#/stores/recordStore'
import { useWsCollection } from '../persist'
import { useAssociationStore } from '../relations/store'
import { linkedRecords, linkedRefs, type LinkedRecord } from '../relations/engine'
import { useRoleOf } from '../relations/roles'
import type { ModuleRole, Ref } from '../types'

export function useRecord(id: string | undefined): CrmRecord | undefined {
  return useRecordStore((s) => s.records.find((r) => r.id === id))
}

/** Every record linked to `record` (relationship fields both ways + associations), with its role. */
export function useRecordLinks(record: CrmRecord | undefined): (LinkedRecord & { role: ModuleRole })[] {
  const modules = useAllModules()
  const records = useRecordStore((s) => s.records)
  const associations = useWsCollection(useAssociationStore)
  const roleOf = useRoleOf()
  return useMemo(() => {
    if (!record) return []
    const map = new Map(records.map((r) => [r.id, r]))
    return linkedRecords(record, modules, map, associations).map((l) => ({ ...l, role: roleOf(l.module) }))
  }, [record, modules, records, associations, roleOf])
}

/** Ids of objects of `kind` linked to any of the refs. */
export function useIdsLinkedTo(refs: Ref[], kind: string): Set<string> {
  const associations = useWsCollection(useAssociationStore)
  const key = refs.map((r) => `${r.kind}:${r.id}`).join('|')
  return useMemo(() => {
    const out = new Set<string>()
    for (const r of refs) for (const l of linkedRefs(associations, r, kind)) out.add(l.ref.id)
    return out
  }, [associations, key, kind]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** Refs linked to one object (for the "linked to" chips of an invoice, a document…). */
export function useRefsOf(ref: Ref | null, kind?: string): Ref[] {
  const associations = useWsCollection(useAssociationStore)
  return useMemo(() => (ref ? linkedRefs(associations, ref, kind).map((l) => l.ref) : []), [associations, ref?.kind, ref?.id, kind]) // eslint-disable-line react-hooks/exhaustive-deps
}
