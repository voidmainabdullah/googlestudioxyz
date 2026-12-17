import { useState } from 'react'
import { Button } from '#/components/ui/Button'
import { Modal } from '#/components/ui/Modal'
import { Field, Input } from '#/components/ui/controls'
import { Card, EmptyState, Notice } from '#/components/ui/misc'
import { errorMessage } from '#/lib/api'
import { isValidFeatureKey } from '#/lib/planValidation'
import { toast } from '#/utils/toast'
import { cellKey, type Mode } from './draft'
import { useOwner } from './OwnerDraft'
import { SectionActions } from './SaveBar'
import { ownerPut, SectionHeader } from './shared'
import { NumField, OwnerCheck, OwnerSelect } from './ui'

const MODES: { value: Mode; label: string; hint: string }[] = [
  { value: 'free', label: 'Included', hint: 'free' },
  { value: 'premium', label: 'Premium', hint: 'paid' },
  { value: 'limited', label: 'Limited', hint: 'daily cap' },
  { value: 'disabled', label: 'Disabled', hint: 'off' },
]

/** Plans as columns, features as rows. Every cell is enforced on the backend by requireFeature(). */
export function MatrixSection() {
  const o = useOwner()
  const { plans, features } = o.cfg
  const [adding, setAdding] = useState(false)
  const [nf, setNf] = useState({ key: '', label: '', description: '', supportsLimit: false })
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const dirty = new Set(o.changes.filter((c) => c.section === 'matrix').map((c) => c.id))

  async function addFeature() {
    setError(undefined)
    if (!isValidFeatureKey(nf.key)) return setError('The feature id must be lowercase letters, numbers and underscores (for example “bulk_export”).')
    if (features.some((f) => f.key === nf.key)) return setError('A feature with that id already exists.')
    if (!nf.label.trim()) return setError('Give the feature a name.')
    setBusy(true)
    try {
      await ownerPut('features', { key: nf.key, label: nf.label, description: nf.description, supportsLimit: nf.supportsLimit, sortOrder: features.length * 10 + 100 })
      // a new feature starts switched off everywhere until the owner decides
      await Promise.all(plans.map((p) => ownerPut('plan-features', { planId: p.id, featureKey: nf.key, mode: 'disabled', limit: null })))
      toast.success('Feature added', 'It is disabled on every plan until you switch it on.')
      setAdding(false)
      setNf({ key: '', label: '', description: '', supportsLimit: false })
      await o.refresh()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <SectionHeader
        title="Feature matrix"
        description="Choose, per plan, whether each feature is included, paid-only, limited (with a daily cap) or off. Saved cells are enforced on the next request."
        actions={<><Button icon="Plus" onClick={() => { setError(undefined); setAdding(true) }}>Add feature</Button><SectionActions section="matrix" /></>}
      />
      {plans.length === 0 || features.length === 0 ? (
        <EmptyState icon="ToggleLeft" title="Nothing to show yet" description={plans.length === 0 ? 'Create a plan first.' : 'Add a feature to start.'} />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-[13px]">
            <caption className="sr-only">Which plan includes which feature</caption>
            <thead className="border-b border-line bg-subtle/50 text-xs text-muted">
              <tr><th scope="col" className="px-4 py-2.5 font-medium">Feature</th>{plans.map((p) => <th scope="col" key={p.id} className="px-3 py-2.5 font-medium">{p.display_name}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line">
              {features.map((f) => (
                <tr key={f.key}>
                  <th scope="row" className="px-4 py-3 text-left font-normal align-top"><div className="font-medium">{f.label}</div><div className="max-w-xs text-xs text-muted"><code>{f.key}</code>{f.description ? ` · ${f.description}` : ''}</div></th>
                  {plans.map((p) => {
                    const k = cellKey(p.id, f.key)
                    const c = o.draft.matrix[k] ?? { mode: 'disabled' as Mode, limit: null }
                    const set = (patch: Partial<typeof c>) => o.update((d) => ({ ...d, matrix: { ...d.matrix, [k]: { ...c, ...patch } } }))
                    return (
                      <td key={p.id} className="px-3 py-2.5 align-top">
                        <div className={dirty.has(`matrix:${k}`) ? 'rounded-lg ring-1 ring-primary/60' : ''}>
                          <OwnerSelect
                            aria-label={`${f.label} on ${p.display_name}`}
                            value={c.mode}
                            onChange={(mode) => set({ mode, limit: mode === 'limited' ? c.limit : null })}
                            options={MODES.map((m) => ({ value: m.value, label: m.label, text: m.label, hint: m.hint, disabled: m.value === 'limited' && !f.supports_limit && c.mode !== 'limited' }))}
                          />
                        </div>
                        {c.mode === 'limited' && <NumField className="mt-1.5" aria-label={`${f.label} daily limit on ${p.display_name}`} value={c.limit} placeholder="Per day (empty = no cap)" max={1_000_000_000_000} onChange={(limit) => set({ limit })} />}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <Modal open={adding} onClose={() => setAdding(false)} title="Add a feature" description="Creates the feature right away. Check it in code with requireFeature(userId, key)." footer={<><Button onClick={() => setAdding(false)}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void addFeature()}>{busy ? 'Adding…' : 'Add feature'}</Button></>}>
        <div className="space-y-3">
          {error && <div role="alert"><Notice tone="danger">{error}</Notice></div>}
          <Field label="Feature id" required><Input value={nf.key} onChange={(e) => setNf({ ...nf, key: e.target.value.toLowerCase() })} placeholder="bulk_export" /></Field>
          <Field label="Name" required><Input value={nf.label} onChange={(e) => setNf({ ...nf, label: e.target.value })} /></Field>
          <Field label="Description"><Input value={nf.description} onChange={(e) => setNf({ ...nf, description: e.target.value })} /></Field>
          <OwnerCheck checked={nf.supportsLimit} onChange={(v) => setNf({ ...nf, supportsLimit: v })} label="Can be limited (daily cap)" />
        </div>
      </Modal>
    </div>
  )
}
