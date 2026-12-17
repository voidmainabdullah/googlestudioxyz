import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { format, parseISO } from 'date-fns'
import { ArrowRight, CalendarDays, CircleDot, Download, FileText, Flag, Image as ImageIcon, Link2, Paperclip, Plus, Share2, Tag, Trash2, Users, Video, X } from 'lucide-react'
import type { FileMeta } from '#/types'
import { useModules, useRecords, useUsers } from '#/hooks/useData'
import { useRecordStore } from '#/stores/recordStore'
import { useUiStore } from '#/stores/uiStore'
import { getFile, saveFile } from '#/services/storage/fileStorage'
import { recordTitle } from '#/utils/records'
import { cn, uid } from '#/utils/id'
import { copyText, downloadBlob } from '#/utils/download'
import { toast, confirmDialog } from '#/utils/toast'
import { useDialogFocus, useEsc } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Avatar } from '#/components/ui/misc'
import { Input, Select, Switch, Textarea } from '#/components/ui/controls'
import { MultiSelect } from '#/components/ui/Select'
import { DatePicker, DateTimePicker } from '#/components/ui/DatePicker'
import { describeRecurrence } from '#/scheduling/recurrence'
import { KIND_OPTIONS, toItem, type ItemPatch, type PlannerKind, type Subtask, type SubtaskStatus } from '#/planner/model'
import { createItem, updateItem, usePlanner } from '#/planner/usePlanner'
import './planner.css'

const SUB_STATUS: { id: SubtaskStatus; label: string; cls: string }[] = [
  { id: 'pending', label: 'Pending', cls: 'bg-gray-100 text-gray-800 border-gray-200 dark:bg-gray-900/40 dark:text-gray-400 dark:border-gray-700/60' },
  { id: 'in_progress', label: 'In Progress', cls: 'bg-yellow-100 text-yellow-800 border-yellow-200 dark:bg-yellow-900/40 dark:text-yellow-400 dark:border-yellow-700/60' },
  { id: 'completed', label: 'Completed', cls: 'bg-green-100 text-green-800 border-green-200 dark:bg-green-900/40 dark:text-green-400 dark:border-green-700/60' },
]

const sizeText = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} Mb` : n >= 1024 ? `${Math.round(n / 1024)} Kb` : `${n} b`)
const fileIcon = (f: FileMeta) => (f.type.startsWith('image/') ? <ImageIcon size={22} className="text-purple-500" /> : f.type === 'application/pdf' || /\.pdf$/i.test(f.name) ? <FileText size={22} className="text-red-500" /> : <Paperclip size={22} className="text-muted" />)
const niceDate = (v: string, withTime = false) => {
  if (!v) return ''
  try {
    return format(parseISO(v), withTime ? 'MMM d, yyyy · h:mm a' : 'MMMM d, yyyy')
  } catch {
    return v
  }
}

export interface TaskDialogProps {
  open: boolean
  onClose: () => void
  /** an existing task/event; omit to create one */
  itemId?: string | null
  /** prefilled values when creating */
  defaults?: ItemPatch
  breadcrumbs?: string[]
}

/** The task create popup and detail view (task.txt). Edits to an existing item are written straight to its record. */
export function TaskDialog({ open, onClose, itemId, defaults, breadcrumbs = ['Tasks'] }: TaskDialogProps) {
  useEsc(open, onClose)
  const box = useRef<HTMLDivElement | null>(null)
  useDialogFocus(open && typeof document !== 'undefined', box)
  if (!open || typeof document === 'undefined') return null
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-end justify-center p-0 sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label={itemId ? 'Task details' : 'New task'}>
      <div className="ui-fade absolute inset-0 bg-black/60" onClick={onClose} />
      <div ref={box} tabIndex={-1} className="ui-dialog relative flex max-h-[94vh] w-full max-w-4xl flex-col overflow-hidden rounded-t-xl border border-line bg-surface shadow-2xl shadow-slate-200/50 outline-none sm:rounded-xl dark:shadow-black/50">
        <TaskBody key={itemId ?? 'new'} itemId={itemId ?? null} defaults={defaults} breadcrumbs={breadcrumbs} onClose={onClose} />
      </div>
    </div>,
    document.body,
  )
}

function Meta({ icon, label, children, wide }: { icon: ReactNode; label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={cn('flex min-w-0 items-start gap-3', wide && 'md:col-span-2 lg:col-span-3')}>
      <span className="mt-0.5 shrink-0 text-muted">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-muted">{label}</p>
        <div className="mt-1">{children}</div>
      </div>
    </div>
  )
}

function TaskBody({ itemId, defaults, breadcrumbs, onClose }: { itemId: string | null; defaults?: ItemPatch; breadcrumbs: string[]; onClose: () => void }) {
  const { module, statusOptions, priorityOptions } = usePlanner()
  const users = useUsers()
  const record = useRecordStore((s) => (itemId ? s.records.find((r) => r.id === itemId) : undefined))
  const showRecord = useUiStore((s) => s.showRecord)
  const [draft, setDraft] = useState<ItemPatch>(() => ({ kind: 'task', status: statusOptions[0]?.id ?? 'to_do', priority: 'medium', title: '', assignees: [], tags: [], subtasks: [], links: [], description: '', ...defaults }))
  const [files, setFiles] = useState<FileMeta[]>([])
  const [tagText, setTagText] = useState('')
  const [busy, setBusy] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  const creating = !itemId
  const existing = record ? toItem(record) : null
  // one view of the item, whether it is a draft or a stored record
  const v = useMemo(() => {
    if (existing) return { ...existing, attachments: record?.attachments ?? [] }
    return {
      kind: draft.kind ?? 'task', title: draft.title ?? '', status: draft.status ?? 'to_do', priority: draft.priority ?? '', due: draft.due ?? '', start: draft.start ?? '',
      startAt: draft.startAt ?? '', endAt: draft.endAt ?? '', allDay: !!draft.allDay, assignees: draft.assignees ?? [], tags: draft.tags ?? [], description: draft.description ?? '',
      category: draft.category ?? '', subtasks: draft.subtasks ?? [], links: draft.links ?? [], meeting: draft.meeting ?? {}, recurrence: draft.recurrence ?? null, joinUrl: draft.joinUrl ?? '', attachments: files,
    }
  }, [existing, record, draft, files])

  const apply = (patch: ItemPatch) => {
    if (creating) return setDraft((d) => ({ ...d, ...patch }))
    const res = updateItem(itemId, patch)
    if (res && 'errors' in res && res.errors) toast.error('Not saved', Object.values(res.errors)[0])
  }

  useEffect(() => {
    if (itemId && !record) onClose()
  }, [itemId, record, onClose])

  const status = statusOptions.find((o) => o.id === v.status)
  const kind = v.kind as PlannerKind
  const timed = kind !== 'task' || !!v.startAt

  const addFiles = async (list: FileList | null) => {
    if (!list?.length) return
    setBusy(true)
    try {
      for (const f of Array.from(list)) {
        const meta = await saveFile(f, f.name)
        if (!meta) { toast.error('Could not store the file', f.name); continue }
        if (creating) setFiles((x) => [...x, meta])
        else useRecordStore.getState().addAttachment(itemId, meta)
      }
    } finally {
      setBusy(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }
  const removeFile = (f: FileMeta) => (creating ? setFiles((x) => x.filter((y) => y.id !== f.id)) : useRecordStore.getState().removeAttachment(itemId, f.id))
  const download = async (f: FileMeta) => {
    const blob = await getFile(f.id)
    if (blob) downloadBlob(blob, f.name)
    else toast.error('File not found in this browser', f.name)
  }

  const setSub = (id: string, patch: Partial<Subtask>) => apply({ subtasks: v.subtasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) })
  const addSub = () => apply({ subtasks: [...v.subtasks, { id: uid('sub'), title: '', category: v.category || '', status: 'pending', due: v.due || '' }] })
  const addTag = () => {
    const t = tagText.trim()
    if (!t) return
    if (!v.tags.includes(t)) apply({ tags: [...v.tags, t] })
    setTagText('')
  }

  const create = () => {
    if (!module) return
    if (!draft.title?.trim()) return toast.error('Give it a title')
    const res = createItem(module.id, { ...draft, title: draft.title.trim() })
    if ('errors' in res && res.errors) return toast.error('Could not create', Object.values(res.errors)[0])
    for (const f of files) useRecordStore.getState().addAttachment(res.record.id, f)
    toast.success(kind === 'task' ? 'Task created' : kind === 'meeting' ? 'Meeting added' : 'Event added')
    onClose()
  }

  const remove = async () => {
    if (!itemId) return
    if (!(await confirmDialog({ title: 'Move to trash?', message: `“${v.title}” goes to the trash and can be restored from there.`, confirmLabel: 'Move to trash', danger: true }))) return
    const res = useRecordStore.getState().softDelete([itemId])
    if (!res.ok) toast.error('Not deleted', res.message)
    else onClose()
  }

  const share = async () => {
    if (!itemId) return
    const ok = await copyText(`${window.location.origin}/tasks?task=${itemId}`)
    if (ok) toast.success('Link copied')
  }

  const crumbs = [...breadcrumbs, v.title || (creating ? `New ${kind}` : 'Untitled')]

  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-line bg-subtle/40 px-4 py-3">
        <div className="min-w-0 truncate text-sm text-muted">
          {crumbs.map((c, i) => <span key={i}>{i > 0 && <span className="mx-2">/</span>}<span className={cn(i === crumbs.length - 1 && 'text-fg')}>{c}</span></span>)}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!creating && <button type="button" onClick={share} aria-label="Copy link" title="Copy link" className="grid size-8 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-fg"><Share2 size={16} /></button>}
          {!creating && <button type="button" onClick={remove} aria-label="Move to trash" title="Move to trash" className="grid size-8 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-danger"><Trash2 size={16} /></button>}
          <button type="button" onClick={onClose} aria-label="Close" className="grid size-8 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-fg"><X size={16} /></button>
        </div>
      </div>

      <div className="planner-stagger scroll-thin min-h-0 flex-1 space-y-8 overflow-y-auto p-6 md:p-8">
        <div className="space-y-3">
          <div className="inline-flex rounded-lg border border-line bg-subtle p-0.5" role="radiogroup" aria-label="Type">
            {KIND_OPTIONS.map((o) => (
              <button key={o.id} type="button" role="radio" aria-checked={kind === o.id} onClick={() => apply({ kind: o.id as PlannerKind, ...(o.id !== 'task' && !v.startAt ? { startAt: `${v.due || format(new Date(), 'yyyy-MM-dd')}T09:00`, endAt: `${v.due || format(new Date(), 'yyyy-MM-dd')}T10:00` } : {}) })} className={cn('rounded-md px-2.5 py-1 text-[13px] font-medium transition', kind === o.id ? 'bg-surface text-fg' : 'text-muted hover:text-fg')}>{o.label}</button>
            ))}
          </div>
          <input data-autofocus aria-label="Title" value={v.title} placeholder={creating ? `Name this ${kind}…` : 'Untitled'} onChange={(e) => apply({ title: e.target.value })} className="w-full bg-transparent text-3xl font-bold tracking-tight text-fg outline-none placeholder:text-muted-2" />
        </div>

        <div className="grid grid-cols-1 gap-6 text-sm md:grid-cols-2 lg:grid-cols-3">
          <Meta icon={<CircleDot size={18} />} label="Status">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-2 rounded-md border px-2 py-0.5 text-xs font-semibold" style={{ borderColor: `color-mix(in srgb, ${status?.color ?? '#9aa0a6'} 40%, transparent)`, background: `color-mix(in srgb, ${status?.color ?? '#9aa0a6'} 14%, transparent)`, color: status?.color }}>
                <span className="size-2 animate-pulse rounded-full" style={{ background: status?.color ?? '#9aa0a6' }} />{status?.label ?? v.status}
              </span>
              <Select aria-label="Change status" value={v.status} onChange={(e) => apply({ status: e.target.value })} className="h-7 w-auto text-xs">
                {statusOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </Select>
            </div>
          </Meta>
          <Meta icon={<Users size={18} />} label="Assignee">
            <div className="flex flex-wrap items-center gap-2">
              {v.assignees.map((id) => { const u = users.find((x) => x.id === id); return u ? <span key={id} className="flex items-center gap-1.5"><Avatar name={u.name} color={u.color} size={24} /><span className="font-medium">{u.name}</span></span> : null })}
            </div>
            <MultiSelect aria-label="Assignees" className="mt-1.5" value={v.assignees} onValueChange={(ids) => apply({ assignees: ids })} placeholder="Assign people" items={users.map((u) => ({ value: u.id, label: u.name, hint: u.email }))} />
          </Meta>
          <Meta icon={<CalendarDays size={18} />} label="Date">
            {timed ? (
              <div className="space-y-1.5">
                <p className="flex flex-wrap items-center gap-2 font-medium">{niceDate(v.startAt, !v.allDay) || 'No time yet'} <ArrowRight size={14} className="text-muted" /> {niceDate(v.endAt, !v.allDay) || '—'}</p>
                <DateTimePicker aria-label="Starts" value={v.startAt} onChange={(s) => apply({ startAt: s, ...(kind === 'task' && s ? { due: s.slice(0, 10) } : {}), ...(s && (!v.endAt || v.endAt <= s) ? { endAt: format(new Date(parseISO(s).getTime() + 3600000), "yyyy-MM-dd'T'HH:mm") } : {}) })} />
                <DateTimePicker aria-label="Ends" value={v.endAt} min={v.startAt || undefined} onChange={(s) => apply({ endAt: s })} />
                <Switch checked={v.allDay} onChange={(b) => apply({ allDay: b })} label="All day" />
                {v.recurrence && <p className="text-xs text-muted">{describeRecurrence(v.recurrence)}</p>}
              </div>
            ) : (
              <div className="space-y-1.5">
                <p className="flex flex-wrap items-center gap-2 font-medium">{niceDate(v.start) || 'Start'} <ArrowRight size={14} className="text-muted" /> {niceDate(v.due) || 'Due'}</p>
                <div className="grid grid-cols-2 gap-1.5">
                  <DatePicker aria-label="Start date" value={v.start} max={v.due || undefined} onChange={(s) => apply({ start: s })} placeholder="Start" />
                  <DatePicker aria-label="Due date" value={v.due} min={v.start || undefined} onChange={(s) => apply({ due: s })} placeholder="Due" />
                </div>
                <button type="button" className="text-xs text-link hover:underline" onClick={() => apply({ startAt: `${v.due || format(new Date(), 'yyyy-MM-dd')}T09:00`, endAt: `${v.due || format(new Date(), 'yyyy-MM-dd')}T10:00`, due: v.due || format(new Date(), 'yyyy-MM-dd') })}>Block time on the calendar</button>
              </div>
            )}
          </Meta>
          <Meta icon={<Tag size={18} />} label="Tags">
            <div className="flex flex-wrap gap-1.5">
              {v.tags.map((t) => (
                <span key={t} className="inline-flex items-center gap-1 rounded-md bg-subtle px-2 py-0.5 text-xs font-medium">{t}<button type="button" aria-label={`Remove ${t}`} onClick={() => apply({ tags: v.tags.filter((x) => x !== t) })} className="text-muted hover:text-fg"><X size={11} /></button></span>
              ))}
            </div>
            <form className="mt-1.5" onSubmit={(e) => { e.preventDefault(); addTag() }}>
              <Input aria-label="Add tag" value={tagText} onChange={(e) => setTagText(e.target.value)} onBlur={addTag} placeholder="Add a tag and press Enter" className="h-7 text-xs" />
            </form>
          </Meta>
          <Meta icon={<Flag size={18} />} label="Priority">
            <Select aria-label="Priority" value={v.priority} onChange={(e) => apply({ priority: e.target.value })} className="h-8">
              <option value="">None</option>
              {priorityOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </Select>
            <Input aria-label="Category" value={v.category} onChange={(e) => apply({ category: e.target.value })} placeholder="Category (e.g. Discovery)" className="mt-1.5 h-8" />
          </Meta>
          <LinksMeta links={v.links} onChange={(links) => apply({ links })} onOpen={(l) => showRecord(l.moduleId, l.recordId)} />
          <Meta icon={<FileText size={18} />} label="Description" wide>
            <Textarea aria-label="Description" value={v.description} onChange={(e) => apply({ description: e.target.value })} rows={3} placeholder="What needs to happen, and why?" className="text-foreground/80" />
          </Meta>
          {(kind === 'meeting' || v.joinUrl) && (
            <Meta icon={<Video size={18} />} label="Meeting" wide>
              {v.joinUrl ? (
                <div className="flex flex-wrap items-center gap-2">
                  <a href={v.joinUrl} target="_blank" rel="noreferrer" className="truncate font-medium text-link hover:underline">{v.joinUrl}</a>
                  {v.meeting.passcode && <span className="text-xs text-muted">Passcode {v.meeting.passcode}</span>}
                  {v.meeting.status === 'cancelled' && <span className="text-xs font-medium text-danger">Cancelled</span>}
                </div>
              ) : (
                <p className="text-muted">No video link yet.{!creating && <> <a className="text-link hover:underline" href={`/meetings?task=${itemId}`}>Create a Zoom or Google Meet link</a></>}</p>
              )}
            </Meta>
          )}
        </div>

        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 font-semibold"><Paperclip size={18} className="text-muted" />Attachment <span className="rounded-md bg-subtle px-1.5 py-0.5 text-[11px] font-medium text-muted">{v.attachments.length}</span></h3>
            {v.attachments.length > 0 && <Button variant="ghost" size="sm" className="text-link" icon="Download" onClick={() => v.attachments.forEach((f) => void download(f))}>Download All</Button>}
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {v.attachments.map((f) => (
              <div key={f.id} className="group flex items-center gap-3 rounded-lg border border-line bg-subtle/40 p-3">
                {fileIcon(f)}
                <button type="button" onClick={() => void download(f)} className="min-w-0 flex-1 text-left">
                  <p className="truncate text-sm font-medium">{f.name}</p>
                  <p className="text-xs text-muted">{sizeText(f.size)}</p>
                </button>
                <button type="button" aria-label={`Download ${f.name}`} onClick={() => void download(f)} className="text-muted hover:text-fg"><Download size={15} /></button>
                <button type="button" aria-label={`Remove ${f.name}`} onClick={() => removeFile(f)} className="text-muted opacity-0 group-hover:opacity-100 hover:text-danger focus:opacity-100"><X size={15} /></button>
              </div>
            ))}
            <button type="button" disabled={busy} onClick={() => fileInput.current?.click()} aria-label="Add attachment" className="flex min-h-[62px] items-center justify-center rounded-lg border-2 border-dashed border-line p-3 transition-colors hover:bg-subtle/40 disabled:opacity-50">
              <Plus size={22} className="text-muted" />
            </button>
            <input ref={fileInput} type="file" multiple hidden onChange={(e) => void addFiles(e.target.files)} />
          </div>
        </section>

        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">Task List</h3>
            <Button variant="ghost" size="sm" icon="Plus" onClick={addSub}>Add subtask</Button>
          </div>
          {v.subtasks.length === 0 ? (
            <p className="text-[13px] text-muted">Break the work into steps; progress shows on the board card.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-line text-left text-muted">
                    <th className="h-10 w-[50px] px-2 font-medium">No</th>
                    <th className="h-10 px-2 font-medium">Task</th>
                    <th className="h-10 px-2 font-medium">Category</th>
                    <th className="h-10 px-2 font-medium">Status</th>
                    <th className="h-10 px-2 text-right font-medium">Due Date</th>
                    <th className="w-8" />
                  </tr>
                </thead>
                <tbody>
                  {v.subtasks.map((t, i) => {
                    const st = SUB_STATUS.find((x) => x.id === t.status) ?? SUB_STATUS[0]!
                    return (
                      <tr key={t.id} className="border-b border-line last:border-0">
                        <td className="p-2 text-muted">{i + 1}</td>
                        <td className="p-2"><input aria-label={`Subtask ${i + 1}`} value={t.title} placeholder="Describe the step" onChange={(e) => setSub(t.id, { title: e.target.value })} className={cn('w-full bg-transparent font-medium outline-none', t.status === 'completed' && 'text-muted line-through')} /></td>
                        <td className="p-2"><input aria-label={`Category of subtask ${i + 1}`} value={t.category} placeholder="—" onChange={(e) => setSub(t.id, { category: e.target.value })} className="w-full min-w-20 bg-transparent outline-none" /></td>
                        <td className="p-2">
                          <select aria-label={`Status of subtask ${i + 1}`} value={t.status} onChange={(e) => setSub(t.id, { status: e.target.value as SubtaskStatus })} className={cn('rounded-md border px-1.5 py-0.5 text-xs font-medium outline-none', st.cls)}>
                            {SUB_STATUS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                          </select>
                        </td>
                        <td className="p-2 text-right text-muted"><input type="date" aria-label={`Due date of subtask ${i + 1}`} value={t.due} onChange={(e) => setSub(t.id, { due: e.target.value })} className="bg-transparent text-right outline-none" /></td>
                        <td className="p-2"><button type="button" aria-label={`Remove subtask ${i + 1}`} onClick={() => apply({ subtasks: v.subtasks.filter((x) => x.id !== t.id) })} className="text-muted hover:text-danger"><X size={14} /></button></td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {creating && (
        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon="Plus" onClick={create} disabled={!module || !draft.title?.trim()}>Create {kind}</Button>
        </div>
      )}
    </div>
  )
}

/** Linked CRM records (contacts, companies, deals…), clickable; a quick picker adds one. */
function LinksMeta({ links, onChange, onOpen }: { links: { moduleId: string; recordId: string; label: string }[]; onChange: (l: { moduleId: string; recordId: string; label: string }[]) => void; onOpen: (l: { moduleId: string; recordId: string }) => void }) {
  const modules = useModules()
  const [moduleId, setModuleId] = useState('')
  const m = modules.find((x) => x.id === moduleId)
  const records = useRecords(moduleId || undefined)
  return (
    <Meta icon={<Link2 size={18} />} label="Linked records">
      <div className="flex flex-wrap gap-1.5">
        {links.map((l) => (
          <span key={l.recordId} className="inline-flex items-center gap-1 rounded-md bg-subtle px-2 py-0.5 text-xs font-medium">
            <button type="button" onClick={() => onOpen(l)} className="text-link hover:underline">{l.label}</button>
            <button type="button" aria-label={`Unlink ${l.label}`} onClick={() => onChange(links.filter((x) => x.recordId !== l.recordId))} className="text-muted hover:text-fg"><X size={11} /></button>
          </span>
        ))}
      </div>
      <div className="mt-1.5 grid grid-cols-2 gap-1.5">
        <Select aria-label="Link module" value={moduleId} onChange={(e) => setModuleId(e.target.value)} className="h-7 text-xs">
          <option value="">Link to…</option>
          {modules.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </Select>
        {m && (
          <Select aria-label="Record to link" value="" searchable onChange={(e) => {
            const r = records.find((x) => x.id === e.target.value)
            if (r && !links.some((l) => l.recordId === r.id)) onChange([...links, { moduleId: m.id, recordId: r.id, label: recordTitle(m, r) }])
            setModuleId('')
          }} className="h-7 text-xs">
            <option value="">Pick a record</option>
            {records.slice(0, 500).map((r) => <option key={r.id} value={r.id}>{recordTitle(m, r)}</option>)}
          </Select>
        )}
      </div>
    </Meta>
  )
}
