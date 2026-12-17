import { useMemo, useState } from 'react'
import { format } from 'date-fns'
import { ArrowRight, History, Play, Plus, RotateCcw, Trash2, X } from 'lucide-react'
import type { CrmRecord, Module } from '#/types'
import { OPERATORS } from '#/utils/fieldTypes'
import { uid } from '#/utils/id'
import { Button } from '#/components/ui/Button'
import { Input, Select, Switch } from '#/components/ui/controls'
import { Badge, Notice, Tabs } from '#/components/ui/misc'
import type { ConflictPolicy, FieldMapping, MappingConfig, MappingRun, MappingTransform, NullHandling } from './model/types'
import { configOf } from './model/adapter'
import { previewMapping, type Preview } from './model/transform'
import type { DryRunRow } from './model/engineMapping'

export const TRANSFORMS: { id: MappingTransform; label: string }[] = [
  { id: 'none', label: 'No transformation' },
  { id: 'trim', label: 'Trim spaces' },
  { id: 'uppercase', label: 'UPPERCASE' },
  { id: 'lowercase', label: 'lowercase' },
  { id: 'to_text', label: 'Convert to text' },
  { id: 'to_number', label: 'Convert to number' },
  { id: 'round', label: 'Round to whole number' },
  { id: 'date_only', label: 'Date only (drop the time)' },
  { id: 'template', label: 'Template ({{value}})' },
]
export const NULLS: { id: NullHandling; label: string }[] = [
  { id: 'skip', label: 'Leave the target unchanged' },
  { id: 'clear', label: 'Clear the target' },
  { id: 'default', label: 'Write a default value' },
]
export const CONFLICTS: { id: ConflictPolicy; label: string; hint: string }[] = [
  { id: 'overwrite', label: 'Always overwrite', hint: 'The mapped value replaces whatever is in the target.' },
  { id: 'only_if_empty', label: 'Only fill empty targets', hint: 'Targets that already hold a value are skipped.' },
  { id: 'keep_existing', label: 'Keep existing values', hint: 'Never replaces or clears a value someone entered.' },
  { id: 'newest_wins', label: 'Newest change wins', hint: 'When several mappings write here, the most recent source change wins.' },
]

export const STATUS_TONE: Record<FieldMapping['status'], { label: string; color: string }> = {
  draft: { label: 'Draft', color: '#9aa0a6' },
  active: { label: 'Active', color: '#34a853' },
  paused: { label: 'Paused', color: '#f9ab00' },
  error: { label: 'Error', color: '#ea4335' },
}

type Tab = 'configure' | 'preview' | 'history'

interface Props {
  mapping: FieldMapping
  modules: Module[]
  records: CrmRecord[]
  problems: string[]
  warnings: string[]
  runs: MappingRun[]
  canEdit: boolean
  onSave: (config: MappingConfig, activate: boolean) => void
  onToggle: (enabled: boolean) => void
  onDelete: () => void
  onRestore: (version: number) => void
  onPreviewRun: (p: Preview) => void
  /** runs the current settings through the server engine on real records (dry run, nothing written) */
  onServerTest?: (config: MappingConfig) => Promise<DryRunRow[]>
  onClose: () => void
}

const same = (a: MappingConfig, b: MappingConfig) => JSON.stringify(a) === JSON.stringify(b)

function Section({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="space-y-2 rounded-lg border border-line bg-surface p-2.5">
      <div className="flex items-center gap-2"><h4 className="flex-1 text-[12px] font-semibold">{title}</h4>{aside}</div>
      {children}
    </section>
  )
}

const IconBtn = ({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) => (
  <button type="button" aria-label={label} title={label} onClick={onClick} className="shrink-0 rounded p-1 text-muted hover:bg-subtle hover:text-fg">{children}</button>
)

export function MappingInspector(p: Props) {
  const { mapping: m, modules } = p
  const [draft, setDraft] = useState<MappingConfig>(() => configOf(m))
  const [tab, setTab] = useState<Tab>('configure')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [engine, setEngine] = useState<{ busy: boolean; rows?: DryRunRow[]; error?: string }>({ busy: false })
  const saved = configOf(m)
  const dirty = !same(draft, saved)
  const src = modules.find((x) => x.id === m.source.moduleId)
  const tgt = modules.find((x) => x.id === m.target.moduleId)
  const sf = src?.fields.find((f) => f.id === m.source.fieldId)
  const tf = tgt?.fields.find((f) => f.id === m.target.fieldId)
  const set = (patch: Partial<MappingConfig>) => setDraft((d) => ({ ...d, ...patch }))
  const status = p.problems.length ? STATUS_TONE.error : STATUS_TONE[m.status]
  const ro = !p.canEdit

  const runPreview = () => {
    const res = previewMapping({ ...m, ...draft }, modules, p.records)
    setPreview(res)
    p.onPreviewRun(res)
  }
  const runEngine = async () => {
    if (!p.onServerTest) return
    setEngine({ busy: true })
    try {
      setEngine({ busy: false, rows: await p.onServerTest(draft) })
    } catch (e) {
      setEngine({ busy: false, error: e instanceof Error ? e.message : 'The dry run failed.' })
    }
  }
  const recordTitle = (id: string) => {
    const r = p.records.find((x) => x.id === id)
    const titleId = src?.titleFieldId ?? src?.fields[0]?.id
    return (titleId && r ? String(r.data[titleId] ?? '') : '') || id
  }

  const fieldItems = useMemo(() => (src?.fields ?? []).map((f) => ({ value: f.id, label: f.label })), [src])

  return (
    <div className="space-y-3" aria-label="Mapping inspector">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-medium tracking-wide text-muted uppercase">Field mapping</p>
          <h3 className="flex flex-wrap items-center gap-1 text-[13px] font-semibold" data-testid="mapping-title">
            <span className="truncate">{src?.name ?? '?'}.{sf?.label ?? '?'}</span>
            <ArrowRight size={13} className="text-muted" />
            <span className="truncate">{tgt?.name ?? '?'}.{tf?.label ?? '?'}</span>
          </h3>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-muted">
            <Badge color={status.color}><span data-testid="mapping-status">{status.label}</span></Badge>
            <span>{m.version ? `Version ${m.version}` : 'Not saved yet'}</span>
            {dirty && <span className="text-[#f9ab00]">· unsaved changes</span>}
          </div>
        </div>
        <Switch checked={draft.enabled} disabled={ro} aria-label={draft.enabled ? 'Disable mapping' : 'Enable mapping'} onChange={(v) => { set({ enabled: v }); if (m.version) p.onToggle(v) }} />
        <IconBtn label="Close inspector" onClick={p.onClose}><X size={15} /></IconBtn>
      </div>

      {p.problems.length > 0 && <Notice tone="danger"><ul className="list-disc space-y-0.5 pl-4">{p.problems.map((x) => <li key={x}>{x}</li>)}</ul></Notice>}
      {p.warnings.length > 0 && !p.problems.length && <Notice tone="warning"><ul className="list-disc space-y-0.5 pl-4">{p.warnings.map((x) => <li key={x}>{x}</li>)}</ul></Notice>}

      <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'configure', label: 'Configure' }, { id: 'preview', label: 'Preview' }, { id: 'history', label: 'History', count: p.runs.length || undefined }]} />

      {tab === 'configure' && (
        <fieldset disabled={ro} className="space-y-2.5">
          <Section
            title="Conditions"
            aside={<>
              {draft.conditions.length > 1 && (
                <Select aria-label="Condition mode" className="h-7 w-24 text-[12px]" value={draft.conditionMode} onChange={(e) => set({ conditionMode: e.target.value as 'all' | 'any' })}>
                  <option value="all">All match</option><option value="any">Any match</option>
                </Select>
              )}
              <IconBtn label="Add condition" onClick={() => set({ conditions: [...draft.conditions, { id: uid('mcnd'), fieldId: src?.fields[0]?.id ?? '', op: 'not_empty' }] })}><Plus size={14} /></IconBtn>
            </>}
          >
            {draft.conditions.length === 0 ? <p className="text-[12px] text-muted">Runs for every source record.</p> : draft.conditions.map((c) => {
              const needs = OPERATORS.find((o) => o.op === c.op)?.needsValue ?? true
              const upd = (patch: Partial<typeof c>) => set({ conditions: draft.conditions.map((x) => (x.id === c.id ? { ...x, ...patch } : x)) })
              return (
                <div key={c.id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)_auto] items-center gap-1.5" data-testid="condition-row">
                  <Select aria-label="Condition field" className="h-8 text-[12px]" items={fieldItems} value={c.fieldId} onChange={(e) => upd({ fieldId: e.target.value })} />
                  <Select aria-label="Condition operator" className="h-8 text-[12px]" value={c.op} onChange={(e) => upd({ op: e.target.value as typeof c.op })}>
                    {OPERATORS.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
                  </Select>
                  <IconBtn label="Remove condition" onClick={() => set({ conditions: draft.conditions.filter((x) => x.id !== c.id) })}><Trash2 size={13} /></IconBtn>
                  {needs && <Input aria-label="Condition value" className="col-span-2 h-8 text-[12px]" value={c.value ?? ''} onChange={(e) => upd({ value: e.target.value })} placeholder="Value" />}
                </div>
              )
            })}
          </Section>

          <Section title="Value mapping" aside={<IconBtn label="Add value mapping" onClick={() => set({ valueMap: [...draft.valueMap, { id: uid('vmap'), from: '', to: '' }] })}><Plus size={14} /></IconBtn>}>
            {draft.valueMap.length === 0 ? <p className="text-[12px] text-muted">Values are copied as they are.</p> : draft.valueMap.map((v, i) => (
              <div key={v.id} className="flex items-center gap-1.5">
                <Input aria-label={`Value mapping ${i + 1} from`} className="h-8 text-[12px]" value={v.from} placeholder={sf?.options?.[0]?.label ?? 'Source value'} list={sf?.options?.length ? `opts-${m.id}` : undefined} onChange={(e) => set({ valueMap: draft.valueMap.map((x) => (x.id === v.id ? { ...x, from: e.target.value } : x)) })} />
                <ArrowRight size={12} className="shrink-0 text-muted" />
                <Input aria-label={`Value mapping ${i + 1} to`} className="h-8 text-[12px]" value={v.to} placeholder="Target value" onChange={(e) => set({ valueMap: draft.valueMap.map((x) => (x.id === v.id ? { ...x, to: e.target.value } : x)) })} />
                <IconBtn label={`Remove value mapping ${i + 1}`} onClick={() => set({ valueMap: draft.valueMap.filter((x) => x.id !== v.id) })}><Trash2 size={13} /></IconBtn>
              </div>
            ))}
            {sf?.options?.length ? <datalist id={`opts-${m.id}`}>{sf.options.map((o) => <option key={o.id} value={o.label} />)}</datalist> : null}
          </Section>

          <Section title="Transformation">
            <Select aria-label="Transformation" className="h-8 text-[12px]" value={draft.transform} onChange={(e) => set({ transform: e.target.value as MappingTransform })}>
              {TRANSFORMS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </Select>
            {draft.transform === 'template' && <Input aria-label="Template" className="h-8 text-[12px]" value={draft.template ?? ''} placeholder="e.g. Invoice for {{value}}" onChange={(e) => set({ template: e.target.value })} />}
          </Section>

          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
            <Section title="When the source is empty">
              <Select aria-label="Null handling" className="h-8 text-[12px]" value={draft.nullHandling} onChange={(e) => set({ nullHandling: e.target.value as NullHandling })}>
                {NULLS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </Select>
              {draft.nullHandling === 'default' && <Input aria-label="Default value" className="h-8 text-[12px]" value={draft.defaultValue ?? ''} placeholder="Default value" onChange={(e) => set({ defaultValue: e.target.value })} />}
            </Section>
            <Section title="Conflict policy">
              <Select aria-label="Conflict policy" className="h-8 text-[12px]" value={draft.conflictPolicy} onChange={(e) => set({ conflictPolicy: e.target.value as ConflictPolicy })}>
                {CONFLICTS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </Select>
              <p className="text-[11px] text-muted">{CONFLICTS.find((c) => c.id === draft.conflictPolicy)?.hint}</p>
            </Section>
          </div>
        </fieldset>
      )}

      {tab === 'preview' && (
        <div className="space-y-2.5">
          <div className="flex items-center gap-2">
            <p className="flex-1 text-[12px] text-muted">Runs the current settings (saved or not) on the first source records. Nothing is written.</p>
            <Button size="sm" icon="Play" onClick={runPreview}>Run preview</Button>
          </div>
          {preview && (
            <div className="space-y-2" data-testid="mapping-preview">
              <p className="text-[12px]"><strong>{preview.writes}</strong> of {preview.total} source record{preview.total === 1 ? '' : 's'} would write · <strong>{preview.skipped}</strong> skipped · {preview.targetFilled} target value{preview.targetFilled === 1 ? '' : 's'} already filled</p>
              {preview.rows.length === 0 ? <p className="text-[12px] text-muted">{src?.name ?? 'The source module'} has no records yet.</p> : (
                <div className="scroll-thin overflow-x-auto rounded-lg border border-line">
                  <table className="w-full text-[12px]">
                    <thead className="bg-subtle/70 text-[11px] text-muted"><tr><th className="px-2 py-1.5 text-left">Record</th><th className="px-2 py-1.5 text-left">{sf?.label ?? 'Source'}</th><th className="px-2 py-1.5 text-left">{tf?.label ?? 'Target'} gets</th></tr></thead>
                    <tbody>{preview.rows.map((r) => (
                      <tr key={r.recordId} className="border-t border-line">
                        <td className="max-w-[90px] truncate px-2 py-1.5">{r.title}</td>
                        <td className="max-w-[90px] truncate px-2 py-1.5 text-muted">{r.before || '—'}</td>
                        <td className="px-2 py-1.5">{r.outcome.action === 'skip' ? <span className="text-muted italic">skipped: {r.outcome.reason}</span> : r.outcome.text || '—'}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
            </div>
          )}
          {p.onServerTest && (
            <div className="space-y-2 border-t border-line pt-2.5">
              <div className="flex items-center gap-2">
                <p className="flex-1 text-[12px] text-muted">Dry run in the server engine on up to 5 stored records, with the relationship path, coercion and conflict policy it really uses. Nothing is written.</p>
                <Button size="sm" icon="Play" disabled={engine.busy} onClick={() => void runEngine()}>{engine.busy ? 'Testing…' : 'Test in engine'}</Button>
              </div>
              {engine.error && <Notice tone="danger">{engine.error}</Notice>}
              {engine.rows && (engine.rows.length === 0 ? <p className="text-[12px] text-muted">{src?.name ?? 'The source module'} has no records to test with.</p> : (
                <ul className="space-y-1 text-[12px]" data-testid="engine-dry-run">{engine.rows.map((r) => (
                  <li key={r.recordId} className="flex items-start gap-2">
                    <span className="mt-1.5 size-1.5 shrink-0 rounded-full" style={{ background: r.outcome === 'error' ? '#ea4335' : r.outcome === 'skip' ? '#9aa0a6' : '#34a853' }} />
                    <span className="max-w-[110px] shrink-0 truncate font-medium">{recordTitle(r.recordId)}</span>
                    <span className="min-w-0 flex-1 break-words text-muted">{r.outcome === 'write' ? `would write ${r.detail}` : r.outcome === 'skip' ? `skipped: ${r.detail}` : r.detail}</span>
                  </li>
                ))}</ul>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'history' && (
        <div className="space-y-3">
          <div>
            <h4 className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold"><History size={13} />Versions</h4>
            {m.history.length === 0 ? <p className="text-[12px] text-muted">Saved versions appear here.</p> : (
              <ul className="space-y-1">{m.history.map((h) => (
                <li key={h.version} className="flex items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12px]">
                  <span className="font-medium">v{h.version}</span>
                  <span className="min-w-0 flex-1 truncate text-muted">{format(new Date(h.savedAt), 'MMM d, HH:mm')}{h.note ? ` · ${h.note}` : ''}</span>
                  {h.version === m.version ? <span className="text-[11px] text-muted">current</span> : (
                    <button type="button" disabled={ro} onClick={() => p.onRestore(h.version)} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-link hover:bg-subtle disabled:opacity-50" aria-label={`Restore version ${h.version}`}><RotateCcw size={11} />Restore</button>
                  )}
                </li>
              ))}</ul>
            )}
          </div>
          <div>
            <h4 className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold"><Play size={12} />Run log</h4>
            {p.runs.length === 0 ? <p className="text-[12px] text-muted">Nothing has run yet.</p> : (
              <ul className="space-y-1" data-testid="mapping-runs">{p.runs.slice(0, 50).map((r) => (
                <li key={r.id} className="flex items-start gap-2 text-[12px]">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full" style={{ background: r.status === 'error' ? '#ea4335' : r.status === 'skipped' ? '#9aa0a6' : '#34a853' }} />
                  <span className="min-w-0 flex-1">{r.message}</span>
                  <span className="shrink-0 text-[11px] text-muted tabular-nums">{format(new Date(r.at), 'MMM d, HH:mm')}</span>
                </li>
              ))}</ul>
            )}
          </div>
        </div>
      )}

      <div className="sticky bottom-0 -mx-3 flex flex-wrap items-center gap-2 border-t border-line bg-surface/95 px-3 py-2 backdrop-blur">
        <Button size="sm" variant="ghost" icon="Trash2" disabled={ro} onClick={p.onDelete} className="text-danger">Delete</Button>
        <div className="ml-auto flex gap-2">
          {dirty && <Button size="sm" variant="ghost" onClick={() => setDraft(saved)}>Discard</Button>}
          {m.status !== 'active' && <Button size="sm" icon="Save" disabled={ro || (!dirty && m.version > 0)} onClick={() => p.onSave(draft, false)}>Save</Button>}
          <Button size="sm" variant="primary" icon="Zap" disabled={ro || (m.status === 'active' && !dirty)} onClick={() => p.onSave(draft, true)}>{m.status === 'active' ? 'Save' : 'Save & activate'}</Button>
        </div>
      </div>
    </div>
  )
}
