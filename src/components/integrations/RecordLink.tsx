import { useMemo } from 'react'
import { useAllModules, useCtx, useRecords, useWsId } from '#/hooks/useData'
import { findModuleByKind, type CrmKind } from '#/services/integrations/crmMatch'
import { useUiStore } from '#/stores/uiStore'
import { recordTitle } from '#/utils/records'
import { Select } from '#/components/ui/controls'
import { Icon } from '#/components/ui/Icon'

/** The workspace's contacts / companies module, as recognised by the integration matching rules. */
export function useKindModule(kind: CrmKind) {
  const modules = useAllModules()
  const ws = useWsId()
  return findModuleByKind(modules, kind, ws)
}

/** Searchable picker of records of the contacts (or companies) module. */
export function RecordPicker({ kind, value, onChange, placeholder }: { kind: CrmKind; value: string | null; onChange: (id: string | null, label: string | null) => void; placeholder?: string }) {
  const m = useKindModule(kind)
  const records = useRecords(m?.id)
  const ctx = useCtx()
  const items = useMemo(() => (m ? records.map((r) => ({ value: r.id, label: recordTitle(m, r, ctx) || r.id })) : []), [m, records, ctx])
  if (!m) return <p className="text-xs text-muted">No {kind === 'company' ? 'companies' : 'contacts'} module found in this workspace.</p>
  return (
    <Select
      searchable
      value={value ?? ''}
      placeholder={placeholder ?? `Link to a ${m.singularName ?? m.name}`}
      onChange={(e) => {
        const id = e.target.value || null
        onChange(id, id ? (items.find((i) => i.value === id)?.label ?? null) : null)
      }}
      items={[{ value: '', label: 'Not linked' }, ...items]}
    />
  )
}

/** A linked record label that opens the record drawer; falls back to plain text when the record is not in this browser. */
export function RecordChip({ id, label, kind }: { id: string | null; label: string | null; kind: CrmKind }) {
  const m = useKindModule(kind)
  const records = useRecords(m?.id)
  if (!id) return null
  const exists = records.some((r) => r.id === id)
  const text = label ?? (kind === 'company' ? 'Company' : 'Contact')
  if (!m || !exists) return <span className="inline-flex items-center gap-1 text-xs text-muted"><Icon name={kind === 'company' ? 'Building2' : 'User'} size={12} />{text}</span>
  return (
    <button type="button" onClick={() => useUiStore.getState().showRecord(m.id, id)} className="inline-flex items-center gap-1 text-xs font-medium text-link hover:underline">
      <Icon name={kind === 'company' ? 'Building2' : 'User'} size={12} />{text}
    </button>
  )
}
