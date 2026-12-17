import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, Check, Info, Lock, Pencil, X } from 'lucide-react'
import type { CrmRecord, Field, Module } from '#/types'
import { usePerms } from '#/hooks/useData'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { valueOf, type Ctx } from '#/utils/records'
import { cn } from '#/utils/id'
import { confirmDialog, toast } from '#/utils/toast'
import { Spinner, Segmented } from '#/components/ui/misc'
import { Select, Switch } from '#/components/ui/controls'
import { FieldInput } from './FieldInput'
import { FieldValue } from './FieldValue'
import { InlineText, isEditKey, type Activate } from './InlineText'
import { renameOption } from './inlineRename'
import { commitInline, controlFor, editableState, looseInlineValue, toggleValues, uniqueConflict, type CommitDeps, type CommitResult, type Surface } from './inlineEdit'

export { controlFor } from './inlineEdit'
export type { Control, Surface } from './inlineEdit'

/**
 * the real dependencies: the validated record store write (so recalculation and rules run), a loose second write that keeps
 * stage rules and unique values but not format checks, the app's confirm dialog and toasts
 */
const liveDeps: CommitDeps = {
  write: (id, patch) => useRecordStore.getState().update(id, patch, { validate: true }),
  writeLoose: (id, patch) => {
    const rs = useRecordStore.getState()
    const rec = rs.records.find((r) => r.id === id)
    const m = rec && useModuleStore.getState().modules.find((x) => x.id === rec.moduleId)
    if (!rec || !m) return null
    const conflict = uniqueConflict(m, id, patch, rs.records)
    return conflict ? { errors: conflict } : rs.update(id, patch, { validate: false })
  },
  confirm: confirmDialog,
  onError: (title, message) => toast.error(title, message),
}

type Status = 'idle' | 'saving' | 'saved' | 'hint' | 'error'

/**
 * Optimistic save of one field: `shown` is the new value straight away; when the write is refused or throws, `shown` falls back
 * to the stored value (the rollback) and the status turns to 'error'. The toast comes from commitInline. A value that was saved
 * but looks off (or could not be read at all) gets the soft 'hint' status instead.
 */
function useInlineSave(recordId: string, field: Field, stored: unknown, deps: CommitDeps = liveDeps) {
  const [pending, setPending] = useState<{ value: unknown } | null>(null)
  const [status, setStatus] = useState<Status>('idle')
  const [message, setMessage] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const settle = (s: Status) => {
    setStatus(s)
    if (timer.current) clearTimeout(timer.current)
    if (s !== 'idle' && s !== 'saving') timer.current = setTimeout(() => setStatus('idle'), s === 'saved' ? 1200 : 4000)
  }
  const hint = (text: string) => { setMessage(text); settle('hint') }
  const save = async (next: unknown): Promise<CommitResult> => {
    setPending({ value: next })
    settle('saving')
    const res = await commitInline({ recordId, field, prev: stored, next, deps })
    setPending(null)
    if (res.status === 'saved') { if (res.hint) hint(res.hint); else settle('saved') }
    else if (res.status === 'error') { setMessage(res.message); settle('error') } else settle('idle')
    return res
  }
  /** typed text, read loosely for the field's type: saved when it can be, otherwise a hint and nothing written */
  const saveText = (raw: string) => {
    const p = looseInlineValue(field, raw)
    if (!p.ok) { hint(p.hint); return }
    void save(p.value).then((r) => { if (r.status === 'saved' && !r.hint && p.hint) hint(p.hint) })
  }
  return { shown: pending ? pending.value : stored, status, message, save, saveText, hint, busy: status === 'saving' }
}

function StatusMark({ status, message, surface }: { status: Status; message: string; surface: Surface }) {
  if (status === 'idle') return <span className="size-4 shrink-0" aria-hidden />
  return (
    <span className="inline-flex min-w-4 shrink-0 items-center justify-center gap-1" role="status" aria-live="polite">
      {status === 'saving' && <Spinner size={12} />}
      {status === 'saved' && <Check size={13} className="text-success" aria-label="Saved" />}
      {status === 'hint' && <Info size={13} className="text-warning" aria-label={message} />}
      {status === 'hint' && surface === 'drawer' && <span className="text-[11px] text-warning">{message}</span>}
      {status === 'error' && <AlertTriangle size={13} className="text-danger" aria-label={`Not saved: ${message}`} />}
    </span>
  )
}

/** keeps clicks inside a control from opening the row / dragging the card */
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()

interface Props {
  module: Module
  record: CrmRecord
  field: Field
  ctx: Ctx
  surface?: Surface
  /** 'dblclick': a single click on a text value is left to the row (the title column opens the record) */
  activate?: Activate
  /** test seam: replaces the live record store / dialogs */
  deps?: CommitDeps
}

/**
 * One field of one record, editable in place. Toggles for yes/no and two-state choices, a dropdown (or segmented control in the
 * drawer) for longer lists, a date picker, an inline number box that saves on blur or Enter, a text box for text, email, phone and
 * web addresses, and the field's own picker for everything else (people, links, files, tags...). Read-only (with the reason as a
 * tooltip) when the role cannot edit, or the value is calculated / a formula / an auto id.
 */
export function InlineField(props: Props) {
  return <Guarded {...props} />
}

function Guarded({ module, record, field, ctx, surface = 'table', activate, deps }: Props) {
  const perms = usePerms()
  const stored = record.data[field.id]
  const control = controlFor(field, surface)
  const state = editableState(field, { canEditModule: perms.canModule(module, 'edit'), access: perms.fieldAccess(field), trashed: !!record.deletedAt })
  const display = <FieldValue field={field} value={valueOf(module, record, field, ctx)} ctx={ctx} compact={surface !== 'drawer'} />
  if (control === 'readonly' || !state.editable) {
    const reason = state.editable ? 'Calculated automatically' : state.reason
    return (
      <span className="inline-flex max-w-full items-center gap-1.5" title={reason} data-readonly="true">
        <span className="min-w-0 truncate">{display}</span>
        {surface === 'drawer' && <Lock size={11} className="shrink-0 text-muted-2" aria-label={reason} />}
      </span>
    )
  }
  const canRename = perms.can('manageFields')
  return <Editable module={module} record={record} field={field} stored={stored} control={control} surface={surface} activate={activate} display={display} canRename={canRename} deps={deps} />
}

const LINE_TYPES = new Set<Field['type']>(['shortText', 'email', 'phone', 'website', 'password', 'tags'])
const INPUT_TYPE: Partial<Record<Field['type'], 'email' | 'tel' | 'url' | 'password'>> = { email: 'email', phone: 'tel', website: 'url', password: 'password' }
const asText = (field: Field, v: unknown) => (Array.isArray(v) ? v.map(String).join(', ') : v === null || v === undefined ? '' : field.type === 'password' ? '' : String(v))

function Editable({ module, record, field, stored, control, surface, activate, display, canRename, deps }: { module: Module; record: CrmRecord; field: Field; stored: unknown; control: ReturnType<typeof controlFor>; surface: Surface; activate?: Activate; display: ReactNode; canRename: boolean; deps?: CommitDeps }) {
  const { shown, status, message, save, saveText, busy } = useInlineSave(record.id, field, stored, deps)
  // a value edited on double-click leaves single clicks to the row around it (the title column opens the record)
  const passClicks = activate === 'dblclick' && (control === 'text' || control === 'number')
  const wrap = (child: ReactNode, extra?: ReactNode) => (
    <div className="group/inl inline-flex max-w-full min-w-0 items-center gap-1.5" onClick={passClicks ? undefined : stop} onPointerDown={passClicks ? undefined : stop} onKeyDown={stop} data-status={status}>
      {child}
      {extra}
      <StatusMark status={status} message={message} surface={surface} />
    </div>
  )
  const current = (field.options ?? []).find((o) => o.id === shown)
  const renameCurrent = canRename && current ? <RenameOption module={module} field={field} optionId={current.id} label={current.label} /> : null

  if (control === 'toggle') {
    const t = toggleValues(field)
    const on = field.type === 'yesNo' ? !!shown : shown === t.on
    const opt = field.type === 'yesNo' ? null : (field.options ?? []).find((o) => o.id === (on ? t.on : t.off))
    return wrap(
      <>
        <Switch checked={on} disabled={busy} label={`${field.label}: ${on ? t.onLabel : t.offLabel}`} onChange={(v) => void save(v ? t.on : t.off)} />
        {field.type !== 'yesNo' && <span className="truncate text-xs text-muted">{on ? t.onLabel : t.offLabel}</span>}
      </>,
      canRename && opt ? <RenameOption module={module} field={field} optionId={opt.id} label={opt.label} /> : null,
    )
  }
  if (control === 'segmented') {
    return wrap(<Segmented options={(field.options ?? []).map((o) => ({ id: o.id, label: o.label }))} value={String(shown ?? '')} onChange={(v) => void save(v)} />, renameCurrent)
  }
  if (control === 'select') {
    return wrap(
      <Select aria-label={field.label} disabled={busy} value={String(shown ?? '')} onChange={(e) => void save(e.target.value)} className={cn('h-7 py-0 text-xs', surface === 'drawer' && 'h-9 text-[13.5px]')}>
        {!field.required && <option value="">—</option>}
        {(field.options ?? []).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </Select>,
      renameCurrent,
    )
  }
  if (control === 'date') {
    return wrap(<FieldInput field={{ ...field, readOnly: false, required: false }} value={shown} disabled={busy} onChange={(v) => void save(v)} />)
  }
  if (control === 'number') return wrap(<NumberBox field={field} shown={shown} busy={busy} onCommit={saveText} />)
  if (LINE_TYPES.has(field.type) || field.type === 'longText') {
    return wrap(
      <InlineText value={asText(field, shown)} label={field.label} multiline={field.type === 'longText'} activate={activate} inputType={INPUT_TYPE[field.type]} onSave={saveText} className={surface === 'drawer' ? 'whitespace-pre-wrap' : undefined}>
        {display}
      </InlineText>,
    )
  }
  return wrap(<PickerEdit field={field} record={record} module={module} shown={shown} busy={busy} activate={activate} display={display} onCommit={(v) => void save(v)} />)
}

/** The field's own form control (people, links, files, tags, rating, colour, address...) opened in place, saved with ✓ or Ctrl+Enter. */
function PickerEdit({ field, record, module, shown, busy, activate = 'click', display, onCommit }: { field: Field; record: CrmRecord; module: Module; shown: unknown; busy: boolean; activate?: Activate; display: ReactNode; onCommit: (v: unknown) => void }) {
  const [draft, setDraft] = useState<{ value: unknown } | null>(null)
  if (!draft) {
    const open = () => setDraft({ value: shown })
    return (
      <span role="button" tabIndex={0} aria-label={`${field.label}. Press Enter to edit.`} title={activate === 'dblclick' ? 'Double-click to edit' : 'Click to edit'} data-inline-edit=""
        onClick={(e) => { if (activate === 'click') { e.stopPropagation(); open() } }}
        onDoubleClick={(e) => { if (activate === 'click') e.stopPropagation(); open() }}
        onKeyDown={(e) => { if (isEditKey(e)) { e.preventDefault(); e.stopPropagation(); open() } }}
        className="-mx-1 inline-block max-w-full min-w-6 cursor-pointer truncate rounded px-1 align-middle transition-colors hover:bg-black/[0.04] focus-visible:outline-2 focus-visible:outline-primary dark:hover:bg-white/[0.06]">
        {display}
      </span>
    )
  }
  const commit = () => { const v = draft.value; setDraft(null); onCommit(v) }
  return (
    <div className="flex min-w-48 items-start gap-1" onClick={stop} onPointerDown={stop} onMouseDown={stop}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); setDraft(null) } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commit() } }}>
      <div className="min-w-0 flex-1">
        <FieldInput field={{ ...field, readOnly: false, required: false }} value={draft.value} disabled={busy} ownerModuleId={module.id} recordId={record.id} onChange={(v) => setDraft({ value: v })} />
      </div>
      <button type="button" aria-label={`Save ${field.label}`} title="Save (Ctrl+Enter)" onClick={commit} className="grid size-7 shrink-0 place-items-center rounded-md text-success hover:bg-subtle"><Check size={14} /></button>
      <button type="button" aria-label="Cancel" title="Cancel (Esc)" onClick={() => setDraft(null)} className="grid size-7 shrink-0 place-items-center rounded-md text-muted hover:bg-subtle"><X size={14} /></button>
    </div>
  )
}

/** A pencil beside a choice that turns the chosen option's label into a text box (its id, stored on records, stays). */
function RenameOption({ module, field, optionId, label }: { module: Module; field: Field; optionId: string; label: string }) {
  const [editing, setEditing] = useState(false)
  if (!editing) {
    return (
      <button type="button" aria-label={`Rename option ${label}`} title={`Rename option “${label}”`} onClick={() => setEditing(true)}
        className="grid size-5 shrink-0 place-items-center rounded text-muted-2 opacity-0 transition-opacity group-hover/inl:opacity-100 hover:text-fg focus-visible:opacity-100 [@media(hover:none)]:opacity-100">
        <Pencil size={11} />
      </button>
    )
  }
  return <OptionBox label={label} onDone={(next) => { setEditing(false); if (next !== null) { const r = renameOption(module.id, field.id, optionId, next); if (!r.ok) toast.info('Name kept', r.message) } }} />
}

function OptionBox({ label, onDone }: { label: string; onDone: (next: string | null) => void }) {
  const [text, setText] = useState(label)
  const finished = useRef(false)
  const end = (next: string | null) => { if (finished.current) return; finished.current = true; onDone(next === label ? null : next) }
  return (
    <input autoFocus aria-label={`Rename option ${label}`} value={text} onChange={(e) => setText(e.target.value)} onFocus={(e) => e.target.select()} onBlur={() => end(text)}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); end(text) } else if (e.key === 'Escape') { e.preventDefault(); end(null) } }}
      className="h-7 w-28 min-w-0 rounded-md border border-primary bg-app px-1.5 text-xs focus:outline-none" />
  )
}

/** Commits on blur or Enter, Escape puts the old value back. Loose input ("$1,200", "1.5k") is read by the save; nothing is refused here. */
function NumberBox({ field, shown, busy, onCommit }: { field: Field; shown: unknown; busy: boolean; onCommit: (raw: string) => void }) {
  const text = shown === null || shown === undefined ? '' : String(shown)
  const [draft, setDraft] = useState(text)
  const editing = useRef(false)
  const cancelled = useRef(false)
  useEffect(() => { if (!editing.current) setDraft(text) }, [text])
  const commit = () => {
    editing.current = false
    if (cancelled.current) { cancelled.current = false; return }
    if (draft.trim() === text.trim()) return
    onCommit(draft)
  }
  return (
    <input
      type="text"
      inputMode="decimal"
      aria-label={field.label}
      disabled={busy}
      value={draft}
      placeholder="—"
      onFocus={() => { editing.current = true }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur() }
        else if (e.key === 'Escape') { e.preventDefault(); cancelled.current = true; setDraft(text); (e.target as HTMLInputElement).blur() }
      }}
      className="h-7 w-full min-w-0 rounded-md border border-transparent bg-transparent px-1.5 text-right text-[13px] tabular-nums transition hover:border-line focus:border-primary focus:bg-app focus:outline-none disabled:opacity-60"
    />
  )
}
