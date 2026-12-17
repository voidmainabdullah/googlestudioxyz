import { useMemo, useState } from 'react'
import { useAllModules, useCtx, usePerms, useRecords } from '#/hooks/useData'
import { useRecordStore } from '#/stores/recordStore'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { SearchInput } from '#/components/ui/controls'
import { Badge, EmptyState, Segmented } from '#/components/ui/misc'
import { Icon } from '#/components/ui/Icon'
import { recordTitle, searchRecords, titleField } from '#/utils/records'
import { toast } from '#/utils/toast'
import type { ModuleRole } from '../types'
import { ROLE_LABEL, useRoleOf } from '../relations/roles'

/**
 * Pick existing records to link. Typing a name shows matching records first, so an existing contact or company is reused instead
 * of created twice; "Create" only appears when nothing with that exact name exists in the chosen module.
 */
export function LinkPicker({ open, onClose, onPick, excludeIds = [], roles, title = 'Link a record', multiple = true }: { open: boolean; onClose: () => void; onPick: (recordId: string) => void; excludeIds?: string[]; roles?: ModuleRole[]; title?: string; multiple?: boolean }) {
  const modules = useAllModules()
  const roleOf = useRoleOf()
  const perms = usePerms()
  const candidates = useMemo(() => {
    const ms = modules.filter((m) => !m.archived && (!roles || roles.includes(roleOf(m))))
    return ms.sort((a, b) => Number(roleOf(b) !== 'none') - Number(roleOf(a) !== 'none'))
  }, [modules, roles, roleOf])
  const [moduleId, setModuleId] = useState<string>('all')
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const all = useRecords()
  const ctx = useCtx()
  const exclude = new Set([...excludeIds, ...picked])

  const results = useMemo(() => {
    const ms = moduleId === 'all' ? candidates : candidates.filter((m) => m.id === moduleId)
    const out: { id: string; moduleId: string }[] = []
    for (const m of ms) {
      const recs = searchRecords(m, all.filter((r) => r.moduleId === m.id && !r.archived), q, ctx)
      for (const r of recs) if (!exclude.has(r.id)) out.push({ id: r.id, moduleId: m.id })
      if (out.length > 60) break
    }
    return out.slice(0, 60)
  }, [moduleId, candidates, all, q, ctx, excludeIds.join(','), picked.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps

  const createIn = moduleId !== 'all' ? candidates.find((m) => m.id === moduleId) : candidates.length === 1 ? candidates[0] : undefined
  const exact = createIn && q.trim() ? all.find((r) => r.moduleId === createIn.id && recordTitle(createIn, r, ctx).trim().toLowerCase() === q.trim().toLowerCase()) : undefined

  const pick = (id: string) => {
    onPick(id)
    if (multiple) setPicked((p) => [...p, id])
    else close()
  }
  const close = () => {
    setQ('')
    setPicked([])
    onClose()
  }
  const create = () => {
    if (!createIn || !q.trim()) return
    const tf = titleField(createIn)
    if (!tf) return
    const res = useRecordStore.getState().create(createIn.id, { [tf.id]: q.trim() }, { validate: false })
    if (res.record) {
      toast.success(`${createIn.singularName ?? createIn.name} created`, 'Open it later to fill in the remaining fields.')
      pick(res.record.id)
      setQ('')
    }
  }

  return (
    <Modal open={open} onClose={close} title={title} size="lg" footer={<Button variant="primary" onClick={close}>{picked.length ? `Done (${picked.length} linked)` : 'Close'}</Button>}>
      {candidates.length === 0 ? (
        <EmptyState icon="Link2" title="Nothing to link yet" description={roles ? `This workspace has no ${roles.map((r) => ROLE_LABEL[r].many.toLowerCase()).join(' or ')} module.` : 'Create a module first.'} />
      ) : (
        <div className="space-y-3">
          <div className="scroll-thin overflow-x-auto">
            <Segmented options={[{ id: 'all', label: 'All' }, ...candidates.map((m) => ({ id: m.id, label: m.name, icon: m.icon }))]} value={moduleId} onChange={setModuleId} />
          </div>
          <SearchInput value={q} onChange={setQ} placeholder="Search by name, email, phone…" />
          {createIn && q.trim() && perms.canModule(createIn, 'create') && (
            exact ? (
              <p className="text-xs text-muted">"{q.trim()}" already exists in {createIn.name} — link it below instead of creating a duplicate.</p>
            ) : (
              <Button size="sm" icon="Plus" onClick={create}>Create {createIn.singularName ?? createIn.name.replace(/s$/, '')} "{q.trim()}"</Button>
            )
          )}
          {results.length === 0 ? (
            <p className="py-6 text-center text-[13px] text-muted">No matching records.</p>
          ) : (
            <ul className="space-y-1">
              {results.map(({ id, moduleId: mid }) => {
                const r = ctx.records.get(id)!
                const m = ctx.modules.get(mid)!
                return (
                  <li key={id} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm">
                    <Icon name={m.icon} size={14} className="shrink-0" colorful />
                    <span className="min-w-0 flex-1 truncate">{recordTitle(m, r, ctx)}</span>
                    <Badge>{m.name}</Badge>
                    <Button size="xs" variant="soft" icon="Link2" onClick={() => pick(id)}>Link</Button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </Modal>
  )
}
