import { Check, Info } from 'lucide-react'
import type { Module } from '#/types'
import { undecided, type BulkDraft } from '#/genius/service/bulkDraft'
import { Button } from '#/components/ui/Button'
import { Icon } from '#/components/ui/Icon'
import { cn } from '#/utils/id'

/** Review for data sent to one module: the records as they will be saved, the fields that do not exist yet (each needs a yes or no), and Confirm. */
export function BulkCard({ draft, module, onDecide, onConfirm, onCancel }: { draft: BulkDraft; module?: Module; onDecide: (key: string, d: 'create' | 'skip') => void; onConfirm: () => void; onCancel: () => void }) {
  const saved = draft.status === 'saved'
  const waiting = undecided(draft)
  const blocked = waiting.length > 0 || draft.problems.length > 0 || !draft.permission.allowed
  const cols = module ? [...new Set(draft.rows.flatMap((r) => Object.keys(r)))].map((id) => ({ id, label: module.fields.find((f) => f.id === id)?.label ?? id })) : []
  const show = (id: string, v: unknown) => { const f = module?.fields.find((x) => x.id === id); const o = f?.options?.find((x) => x.id === v); return o ? o.label : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v ?? '') }
  const creating = draft.newFields.filter((f) => f.decision === 'create')
  return (
    <div className="scroll-thin h-full overflow-y-auto p-4 sm:p-6" data-testid="bulk-card">
      <div className="mx-auto w-full max-w-[860px] space-y-4">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-subtle"><Icon name="Table" size={17} className="text-link" /></span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-medium">{draft.rows.length} record{draft.rows.length === 1 ? '' : 's'} for {draft.moduleName}</h2>
              <span className={cn('rounded-full border px-2 py-0.5 text-[11px] font-medium', saved ? 'border-success/40 text-success' : 'border-line text-muted')}>{saved ? 'Saved' : 'Draft · not saved yet'}</span>
            </div>
          </div>
        </div>
        {draft.newFields.length > 0 && (
          <div className="rounded-xl border border-line p-3" data-testid="bulk-new-fields">
            <p className="text-[13px] font-medium">These values have no field in {draft.moduleName}. Create a field for each, or leave them out?</p>
            <ul className="mt-2 space-y-2">
              {draft.newFields.map((f) => (
                <li key={f.key} className="flex flex-wrap items-center gap-2 text-[13px]">
                  <span className="min-w-0 flex-1"><b>{f.label}</b> <span className="text-muted">({f.type}) e.g. {f.samples.join(', ')}</span></span>
                  {saved ? <span className="text-muted">{f.decision === 'create' ? 'Created' : 'Skipped'}</span> : (
                    <>
                      <Button size="sm" variant={f.decision === 'create' ? 'primary' : 'secondary'} onClick={() => onDecide(f.key, 'create')}>Create field</Button>
                      <Button size="sm" variant={f.decision === 'skip' ? 'primary' : 'secondary'} onClick={() => onDecide(f.key, 'skip')}>Skip</Button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[420px] text-left text-[13px]" data-testid="bulk-rows">
            <thead><tr className="border-b border-line"><th className="section-label px-3 py-2 font-medium">#</th>{cols.map((c) => <th key={c.id} className="section-label px-3 py-2 font-medium">{c.label}</th>)}{creating.map((f) => <th key={f.key} className="section-label px-3 py-2 font-medium">{f.label} (new)</th>)}</tr></thead>
            <tbody>
              {draft.rows.slice(0, 50).map((r, i) => (
                <tr key={i} className="border-b border-line last:border-0">
                  <td className="px-3 py-2 text-muted">{i + 1}</td>
                  {cols.map((c) => <td key={c.id} className="px-3 py-2">{show(c.id, r[c.id])}</td>)}
                  {creating.map((f) => <td key={f.key} className="px-3 py-2">{draft.pending[i]?.[f.key] ?? ''}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {draft.rows.length > 50 && <p className="text-xs text-muted">Showing the first 50 of {draft.rows.length}. All of them will be added.</p>}
        {draft.notes.length > 0 && <ul className="space-y-1 text-[13px] text-muted">{draft.notes.slice(0, 5).map((n, i) => <li key={i}>{n}</li>)}</ul>}
        {draft.problems.length > 0 && <div role="alert" className="flex items-start gap-2 rounded-xl border border-line bg-surface p-3 text-[13px]"><Info size={15} className="mt-0.5 shrink-0 text-muted" /><span>{draft.problems.slice(0, 4).join('; ')}</span></div>}
        {!draft.permission.allowed && <div role="alert" className="flex items-start gap-2 rounded-xl border border-line bg-surface p-3 text-[13px]"><Info size={15} className="mt-0.5 shrink-0 text-muted" /><span>{draft.permission.message}</span></div>}
        <div className="flex flex-wrap items-center gap-2 pb-2">
          {saved ? <span className="flex items-center gap-1.5 text-[13px] text-success"><Check size={15} />Added to {draft.moduleName}.</span> : (
            <>
              <Button variant="primary" size="md" icon="Check" onClick={onConfirm} disabled={blocked} title={waiting.length ? 'Decide on the new fields first' : undefined}>{creating.length ? `Create ${creating.length} field${creating.length === 1 ? '' : 's'} and add ${draft.rows.length}` : `Add ${draft.rows.length} record${draft.rows.length === 1 ? '' : 's'}`}</Button>
              <Button size="md" variant="ghost" onClick={onCancel}>Cancel</Button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
