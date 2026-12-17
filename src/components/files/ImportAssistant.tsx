import { useMemo, useRef, useState } from 'react'
import { format } from 'date-fns'
import { AlertTriangle, ArrowRight, CheckCircle2, CircleAlert, FileSpreadsheet } from 'lucide-react'
import type { Field, Module } from '#/types'
import { Button } from '#/components/ui/Button'
import { Select } from '#/components/ui/controls'
import { Modal } from '#/components/ui/Modal'
import { Notice, Spinner } from '#/components/ui/misc'
import { useCtx, useModules, usePerms, useRecords } from '#/hooks/useData'
import { commitPlan, currentRights, problemRows, type ImportSummary } from '#/imports/commit'
import { importableFields, proposeMapping, setColumn, unresolvedFields, type ImportSource, type Mapping, type MappingProposal } from '#/imports/mapping'
import { buildPlan, rowErrors, type DuplicatePolicy, type Plan, type PlanRow, type RowAction } from '#/imports/plan'
import { useImportAssistant } from '#/stores/importAssistantStore'
import { toCsv } from '#/utils/csv'
import { downloadText, safeFileName } from '#/utils/download'
import { titleField } from '#/utils/records'
import { toast } from '#/utils/toast'
import { cn } from '#/utils/id'

type Step = 'module' | 'map' | 'preview' | 'running' | 'done'

/** Global host: mounted once; opens when Geni (or an attached file's Import button) asks for an import. */
export function ImportAssistant() {
  const request = useImportAssistant((s) => s.request)
  const close = useImportAssistant((s) => s.close)
  if (!request) return null
  return <Assistant source={request.source} initialModuleId={request.moduleId} origin={request.origin} onClose={close} />
}

const POLICIES: { id: DuplicatePolicy; label: string; hint: string }[] = [
  { id: 'skip', label: 'Skip duplicates', hint: 'Rows that match an existing record are left out. Nothing existing is touched.' },
  { id: 'merge', label: 'Merge: fill empty fields', hint: 'Adds values the existing record is missing. Values it already has are kept, never replaced.' },
  { id: 'overwrite', label: 'Merge and overwrite', hint: 'Also replaces differing values on the existing record with the file’s values. Use with care.' },
]

function Assistant({ source, initialModuleId, origin, onClose }: { source: ImportSource; initialModuleId?: string; origin: 'file' | 'geni'; onClose: () => void }) {
  const modules = useModules()
  const perms = usePerms()
  const ctx = useCtx()
  const records = useRecords()
  const allowed = useMemo(() => modules.filter((m) => perms.canModule(m, 'create') || perms.canModule(m, 'edit')), [modules, perms])
  const [moduleId, setModuleId] = useState<string | undefined>(initialModuleId)
  const [step, setStep] = useState<Step>(initialModuleId ? 'map' : 'module')
  const module = modules.find((m) => m.id === moduleId)
  const fields = useMemo(() => (module ? importableFields(module).filter((f) => perms.fieldAccess(f) === 'edit') : []), [module, perms])
  const proposal = useMemo<MappingProposal | null>(() => (module ? proposeMapping(fields, source) : null), [module, fields, source])
  const [mapping, setMapping] = useState<Mapping | null>(null)
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(new Set())
  const [policy, setPolicy] = useState<DuplicatePolicy>('skip')
  const [rowActions, setRowActions] = useState<Record<number, RowAction>>({})
  const [filter, setFilter] = useState<'all' | PlanRow['outcome']>('all')
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [summary, setSummary] = useState<ImportSummary | null>(null)
  const [frozen, setFrozen] = useState<Plan | null>(null)
  const cancelled = useRef(false)

  const activeMapping = mapping ?? proposal?.mapping ?? {}
  const livePlan = useMemo(
    () => (module && step === 'preview' ? buildPlan({ module, source, mapping: activeMapping, existing: records, ctx, policy, rowActions }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [module, source, activeMapping, records, ctx, policy, rowActions, step],
  )
  const plan = frozen ?? livePlan

  const pickModule = (m: Module) => {
    setModuleId(m.id)
    setMapping(null)
    setConfirmed(new Set())
    setRowActions({})
    setStep('map')
  }
  const unresolved = proposal && module ? unresolvedFields(fields, proposal, activeMapping, confirmed) : { needsConfirmation: [], missingRequired: [] }
  const mappedCount = Object.values(activeMapping).filter((c) => c.length).length
  const canPreview = !!module && mappedCount > 0 && !unresolved.needsConfirmation.length && !unresolved.missingRequired.length

  const run = async () => {
    if (!module || !plan) return
    cancelled.current = false
    setFrozen(plan)
    setStep('running')
    setProgress({ done: 0, total: plan.counts.create + plan.counts.update })
    const out = await commitPlan(module, plan, { source: source.name, onProgress: (done, total) => setProgress({ done, total }), isCancelled: () => cancelled.current, allowed: currentRights(module) })
    setSummary(out)
    setStep('done')
    if (out.blocked) toast.error('Nothing was imported', out.blocked)
    else if (out.created + out.updated) toast.success(`Imported: ${out.created} created, ${out.updated} merged`)
  }

  const downloadProblems = () => {
    if (!plan) return
    const rows = problemRows(plan, summary)
    const out = [['Row', 'Problem'], ...rows.map((r) => [String(r.n), r.reason])]
    downloadText(toCsv(out), `${safeFileName(module?.name ?? 'import')}-problems-${format(new Date(), 'yyyyMMdd-HHmm')}.csv`, 'text/csv')
  }

  const title = module ? `Import into ${module.name}` : 'Import data'
  const blockedNow = step === 'running'
  const footer =
    step === 'module' ? <Button onClick={onClose}>Cancel</Button>
    : step === 'map' ? (
      <>
        <Button onClick={onClose}>Cancel</Button>
        {!initialModuleId && <Button onClick={() => setStep('module')}>Change module</Button>}
        <Button variant="primary" disabled={!canPreview} onClick={() => setStep('preview')} iconRight={<ArrowRight size={14} />}>Review import</Button>
      </>
    )
    : step === 'preview' ? (
      <>
        <Button onClick={onClose}>Cancel</Button>
        <Button onClick={() => setStep('map')}>Back to mapping</Button>
        <Button variant="primary" disabled={!plan || plan.counts.create + plan.counts.update === 0} onClick={() => void run()}>
          {plan ? `Import ${plan.counts.create} new${plan.counts.update ? `, merge ${plan.counts.update}` : ''}` : 'Import'}
        </Button>
      </>
    )
    : step === 'running' ? <Button onClick={() => { cancelled.current = true }}>Stop after this batch</Button>
    : <Button variant="primary" onClick={onClose}>Close</Button>

  return (
    <Modal open onClose={blockedNow ? () => undefined : onClose} size="xl" title={title} description={origin === 'geni' ? 'Prepared by Genius from your file. Nothing is saved until you confirm.' : 'Check the column mapping and the preview. Nothing is saved until you confirm.'} footer={footer}>
      <div className="mb-4 flex flex-wrap items-center gap-2 text-[13px]">
        <FileSpreadsheet size={15} className="text-link" />
        <strong className="truncate">{source.name}</strong>
        <span className="text-muted">· {source.rows.length.toLocaleString('en-US')} rows · {source.headers.length} columns</span>
      </div>

      {step === 'module' && (
        <section aria-label="Choose a module">
          <h4 className="mb-2 text-sm font-semibold">Which module should these rows go into?</h4>
          {allowed.length === 0 ? <Notice tone="warning">Your role cannot add or change records in any module of this workspace.</Notice> : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {allowed.map((m) => (
                <li key={m.id}>
                  <button type="button" onClick={() => pickModule(m)} className="flex w-full items-center justify-between rounded-lg border border-line px-3 py-2.5 text-left text-[13.5px] transition hover:border-primary hover:bg-subtle">
                    <span className="font-medium">{m.name}</span>
                    <span className="text-xs text-muted">{records.filter((r) => r.moduleId === m.id).length} records</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {step === 'map' && module && proposal && <MapStep fields={fields} source={source} proposal={proposal} mapping={activeMapping} setMapping={setMapping} confirmed={confirmed} setConfirmed={setConfirmed} unresolved={unresolved} />}

      {step === 'preview' && module && plan && <PreviewStep module={module} source={source} fields={fields} plan={plan} policy={policy} setPolicy={setPolicy} rowActions={rowActions} setRowActions={setRowActions} filter={filter} setFilter={setFilter} />}

      {step === 'running' && (
        <div className="space-y-3 py-8 text-center" role="status" aria-live="polite">
          <Spinner size={22} />
          <p className="text-sm font-medium">Importing… {progress.done.toLocaleString('en-US')} of {progress.total.toLocaleString('en-US')}</p>
          <div className="mx-auto h-1.5 max-w-sm overflow-hidden rounded bg-subtle"><div className="h-full rounded bg-primary transition-all" style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} /></div>
        </div>
      )}

      {step === 'done' && summary && plan && <DoneStep summary={summary} plan={plan} onDownload={downloadProblems} />}
    </Modal>
  )
}

// ---------------------------------------------------------------- mapping

const pct = (n: number) => `${Math.round(n * 100)}%`

function MapStep({ fields, source, proposal, mapping, setMapping, confirmed, setConfirmed, unresolved }: {
  fields: Field[]
  source: ImportSource
  proposal: MappingProposal
  mapping: Mapping
  setMapping: (m: Mapping) => void
  confirmed: ReadonlySet<string>
  setConfirmed: (s: ReadonlySet<string>) => void
  unresolved: { needsConfirmation: Field[]; missingRequired: Field[] }
}) {
  const sample = (cols: number[]) => source.rows.slice(0, 2).map((r) => cols.map((c) => r[c] ?? '').filter(Boolean).join(' ')).filter(Boolean).join(' · ')
  const used = new Set(Object.values(mapping).flat())
  return (
    <section className="space-y-3" aria-label="Map columns to fields">
      <h4 className="text-sm font-semibold">Match the file’s columns to this module’s fields</h4>
      {unresolved.needsConfirmation.length > 0 && <Notice tone="warning">{unresolved.needsConfirmation.length} match{unresolved.needsConfirmation.length === 1 ? ' is' : 'es are'} a guess. Confirm each one, or pick a different column.</Notice>}
      {unresolved.missingRequired.length > 0 && <Notice tone="danger">Required field{unresolved.missingRequired.length === 1 ? '' : 's'} with no column: {unresolved.missingRequired.map((f) => f.label).join(', ')}.</Notice>}
      <ul className="divide-y divide-line rounded-lg border border-line">
        {fields.map((f) => {
          const m = proposal.matches.find((x) => x.fieldId === f.id)!
          const cols = mapping[f.id] ?? []
          const untouched = cols.join(',') === m.columns.join(',')
          const needs = unresolved.needsConfirmation.some((x) => x.id === f.id)
          const ok = cols.length > 0 && !needs
          const value = cols.length ? cols.join('+') : ''
          const options = [...m.candidates.map((c) => c.column)]
          for (let i = 0; i < source.headers.length; i++) if (!options.includes(i)) options.push(i)
          return (
            <li key={f.id} className={cn('grid gap-2 px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto] sm:items-center', needs && 'bg-subtle')}>
              <div className="min-w-0">
                <div className="truncate text-[13px] font-medium">{f.label}{f.required && <span className="text-danger"> *</span>}</div>
                <div className="text-[11px] text-muted">{f.type}</div>
              </div>
              <div className="min-w-0">
                <Select aria-label={`Column for ${f.label}`} className="h-8 text-[13px]" value={value} onChange={(e) => setMapping(setColumn(mapping, f.id, e.target.value ? e.target.value.split('+').map(Number) : []))}>
                  <option value="">— Don’t import —</option>
                  {m.columns.length > 1 && <option value={m.columns.join('+')}>{m.columns.map((c) => source.headers[c]).join(' + ')} (joined)</option>}
                  {options.map((c) => {
                    const cand = m.candidates.find((x) => x.column === c)
                    return <option key={c} value={String(c)} disabled={used.has(c) && !cols.includes(c)}>{source.headers[c] || `Column ${c + 1}`}{cand ? ` (${pct(cand.score)})` : ''}</option>
                  })}
                </Select>
                {cols.length > 0 && <div className="mt-1 truncate text-[11px] text-muted" title={sample(cols)}>e.g. {sample(cols) || 'empty'}</div>}
              </div>
              <div className="flex items-center gap-2 sm:justify-end">
                {ok && <span className="flex items-center gap-1 text-[11px] text-success"><CheckCircle2 size={13} /> {untouched && m.status === 'confident' ? 'Matched' : 'Confirmed'}</span>}
                {!cols.length && <span className="text-[11px] text-muted">Not imported</span>}
                {needs && (
                  <>
                    <span className="flex items-center gap-1 text-[11px] text-warning" title={m.reason}><AlertTriangle size={13} /> Needs confirmation</span>
                    <Button size="xs" onClick={() => setConfirmed(new Set([...confirmed, f.id]))}>Confirm</Button>
                  </>
                )}
              </div>
              {needs && <p className="text-[11px] text-muted sm:col-span-3">Why: {m.reason}.</p>}
            </li>
          )
        })}
      </ul>
      {(() => {
        const unused = source.headers.map((h, i) => ({ h, i })).filter((x) => !used.has(x.i))
        return unused.length ? <p className="text-xs text-muted">Not imported: {unused.map((x) => x.h || `Column ${x.i + 1}`).join(', ')}.</p> : null
      })()}
    </section>
  )
}

// ---------------------------------------------------------------- preview

const OUTCOME_LABEL: Record<PlanRow['outcome'], string> = { create: 'New', update: 'Merge', skip: 'Skip', invalid: 'Invalid' }
const OUTCOME_CLS: Record<PlanRow['outcome'], string> = { create: 'text-success', update: 'text-link', skip: 'text-muted', invalid: 'text-danger' }

function PreviewStep({ module, source, fields, plan, policy, setPolicy, rowActions, setRowActions, filter, setFilter }: {
  module: Module
  source: ImportSource
  fields: Field[]
  plan: Plan
  policy: DuplicatePolicy
  setPolicy: (p: DuplicatePolicy) => void
  rowActions: Record<number, RowAction>
  setRowActions: (r: Record<number, RowAction>) => void
  filter: 'all' | PlanRow['outcome']
  setFilter: (f: 'all' | PlanRow['outcome']) => void
}) {
  const c = plan.counts
  const tf = titleField(module)
  const cells = (r: PlanRow) => fields.filter((f) => r.data[f.id] !== undefined).slice(0, 3).map((f) => `${f.label}: ${String(r.data[f.id])}`).join(' · ') || '—'
  const shown = plan.rows.filter((r) => filter === 'all' || r.outcome === filter).slice(0, 100)
  const warnings = plan.rows.flatMap((r) => r.issues.filter((i) => i.level === 'warning').map((i) => `Row ${r.n}: ${i.message}`))
  const stat = (label: string, n: number, cls: string, f: 'all' | PlanRow['outcome']) => (
    <button type="button" onClick={() => setFilter(filter === f ? 'all' : f)} aria-pressed={filter === f} className={cn('rounded-lg border px-3 py-2 text-left transition hover:bg-subtle', filter === f ? 'border-primary bg-subtle' : 'border-line')}>
      <div className={cn('text-lg font-semibold tabular-nums', cls)}>{n.toLocaleString('en-US')}</div>
      <div className="text-[11px] text-muted">{label}</div>
    </button>
  )
  return (
    <section className="space-y-4" aria-label="Import preview">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label="Counts">
        {stat('New records', c.create, 'text-success', 'create')}
        {stat('Merged into existing', c.update, 'text-link', 'update')}
        {stat('Skipped', c.skip, 'text-muted', 'skip')}
        {stat('Invalid (not imported)', c.invalid, 'text-danger', 'invalid')}
      </div>
      {c.duplicates > 0 && (
        <div className="rounded-lg border border-line p-3">
          <h4 className="text-sm font-semibold">{c.duplicates} row{c.duplicates === 1 ? ' looks' : 's look'} like records you already have</h4>
          <p className="mb-2 text-xs text-muted">Matched by email, phone or name. Choose what happens to them; you can change single rows below.</p>
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Duplicates">
            {POLICIES.map((p) => (
              <label key={p.id} className={cn('cursor-pointer rounded-lg border p-2.5 text-[12.5px]', policy === p.id ? 'border-primary bg-subtle' : 'border-line hover:bg-subtle')}>
                <input type="radio" name="dup-policy" className="sr-only" checked={policy === p.id} onChange={() => { setPolicy(p.id); setRowActions({}) }} />
                <span className="block font-medium">{p.label}</span>
                <span className="mt-0.5 block text-[11px] text-muted">{p.hint}</span>
              </label>
            ))}
          </div>
          {c.overwritten > 0 && <Notice tone="warning">{c.overwritten} existing value{c.overwritten === 1 ? ' will' : 's will'} be replaced. This is shown for each row below.</Notice>}
          {c.update > 0 && <p className="mt-2 text-xs text-muted">{c.filled} empty field{c.filled === 1 ? '' : 's'} will be filled on existing records.</p>}
        </div>
      )}
      {plan.warnings.map((w) => <Notice key={w} tone="warning">{w}</Notice>)}
      {warnings.length > 0 && <Notice tone="warning"><span title={warnings.join('\n')}>{warnings.length} value{warnings.length === 1 ? '' : 's'} to double-check, e.g. {warnings[0]}</span></Notice>}
      <div className="overflow-hidden rounded-lg border border-line">
        <div className="flex items-center justify-between bg-subtle px-3 py-1.5 text-xs font-semibold"><span>{filter === 'all' ? 'All rows' : `${OUTCOME_LABEL[filter]} rows`} (showing {shown.length} of {plan.rows.filter((r) => filter === 'all' || r.outcome === filter).length})</span></div>
        <ul className="scroll-thin max-h-72 divide-y divide-line overflow-y-auto text-[12.5px]">
          {shown.map((r) => (
            <li key={r.n} className="grid gap-1 px-3 py-2 sm:grid-cols-[3rem_4.5rem_minmax(0,1fr)_auto] sm:items-start">
              <span className="text-muted">#{r.n}</span>
              <span className={cn('font-medium', OUTCOME_CLS[r.outcome])}>{OUTCOME_LABEL[r.outcome]}</span>
              <div className="min-w-0">
                <div className="truncate" title={cells(r)}>{tf && r.data[tf.id] ? String(r.data[tf.id]) : cells(r)}</div>
                <div className="truncate text-[11px] text-muted" title={cells(r)}>{cells(r)}</div>
                {r.reason && <div className={cn('text-[11px]', r.outcome === 'invalid' ? 'text-danger' : 'text-muted')}>{r.outcome === 'invalid' ? rowErrors(r).join('; ') : r.reason}</div>}
                {r.changes?.map((ch) => <div key={ch.fieldId} className="text-[11px] text-muted">{ch.kind === 'fill' ? `Fills ${ch.label}: ${String(ch.to)}` : <span className="text-warning">Overwrites {ch.label}: “{String(ch.from)}” → “{String(ch.to)}”</span>}</div>)}
                {r.kept?.map((k) => <div key={k.label} className="text-[11px] text-muted">Keeps {k.label}: “{String(k.existing)}” (file has “{String(k.incoming)}”)</div>)}
              </div>
              {(r.match || r.sameAsRow) && (
                <Select aria-label={`What to do with row ${r.n}`} className="h-7 w-40 text-xs" value={rowActions[r.n] ?? ''} onChange={(e) => setRowActions({ ...rowActions, ...(e.target.value ? { [r.n]: e.target.value as RowAction } : {}) })}>
                  <option value="">Use setting above</option>
                  <option value="skip">Skip this row</option>
                  {r.match && <option value="merge">Merge (fill empty)</option>}
                  {r.match && <option value="overwrite">Merge and overwrite</option>}
                  <option value="create">Create anyway</option>
                </Select>
              )}
            </li>
          ))}
          {shown.length === 0 && <li className="px-3 py-4 text-center text-muted">No rows here.</li>}
        </ul>
      </div>
      <p className="text-[11px] text-muted">Rows are checked against {module.name}’s own rules ({source.headers.length} columns read). Records are created in this workspace and recorded in the activity log.</p>
    </section>
  )
}

// ---------------------------------------------------------------- result

function DoneStep({ summary, plan, onDownload }: { summary: ImportSummary; plan: Plan; onDownload: () => void }) {
  if (summary.blocked) {
    return (
      <div className="space-y-3 py-6 text-center" role="alert">
        <div className="mx-auto grid size-12 place-items-center rounded-xl bg-danger/15 text-danger"><CircleAlert size={24} /></div>
        <h3 className="text-base font-semibold">Nothing was imported</h3>
        <p className="text-sm text-muted">{summary.blocked}</p>
      </div>
    )
  }
  const problems = problemRows(plan, summary)
  const failed = summary.failed.length
  return (
    <div className="space-y-4 py-2" role="status">
      <div className="text-center">
        <div className={cn('mx-auto grid size-12 place-items-center rounded-xl', failed ? 'bg-subtle text-warning' : 'bg-success/15 text-success')}>{failed ? <AlertTriangle size={24} /> : <CheckCircle2 size={24} />}</div>
        <h3 className="mt-2 text-base font-semibold">{summary.cancelled ? 'Import stopped' : failed ? 'Import finished with problems' : 'Import finished'}</h3>
      </div>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5 text-center">
        {[['Created', summary.created], ['Merged', summary.updated], ['Skipped', summary.skipped], ['Invalid', summary.invalid], ['Failed to save', failed]].map(([label, n]) => (
          <div key={String(label)} className="rounded-lg border border-line px-2 py-2"><dd className="text-lg font-semibold tabular-nums">{n}</dd><dt className="text-[11px] text-muted">{label}</dt></div>
        ))}
      </dl>
      {summary.cancelled && <Notice tone="warning">You stopped the import. Rows already saved stay saved; the rest were not imported.</Notice>}
      {problems.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-line">
          <div className="flex items-center justify-between bg-subtle px-3 py-1.5 text-xs font-semibold"><span>Rows that were not imported because of a problem</span><Button size="xs" onClick={onDownload}>Download (CSV)</Button></div>
          <ul className="scroll-thin max-h-44 divide-y divide-line overflow-y-auto text-xs">
            {problems.slice(0, 100).map((p) => <li key={`${p.n}-${p.reason}`} className="px-3 py-1.5"><strong>Row {p.n}:</strong> {p.reason}</li>)}
          </ul>
        </div>
      )}
    </div>
  )
}
