import { useState } from 'react'
import { useAllModules, useCtx, useUsers, useWsId } from '#/hooks/useData'
import { useRecordStore } from '#/stores/recordStore'
import { ensureTasksModule } from '#/services/moduleService'
import { tasksFields } from '#/services/defaults'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Field, Input, Select, Textarea } from '#/components/ui/controls'
import { DatePicker } from '#/components/ui/DatePicker'
import { recordTitle, titleField } from '#/utils/records'
import { toast } from '#/utils/toast'
import type { Ref } from '../types'
import { linkRecords } from '../relations/store'
import { LinksField } from './LinksField'

/** Creates a task in the workspace's Tasks module (the same records My Tasks shows) and links it to the given records. */
export function TaskDialog({ links: initial, onClose }: { links: Ref[]; onClose: () => void }) {
  const ws = useWsId()
  const users = useUsers()
  const ctx = useCtx()
  const [title, setTitle] = useState('')
  const [due, setDue] = useState(new Date(Date.now() + 86400000).toISOString().slice(0, 10))
  const [priority, setPriority] = useState('medium')
  const [assignee, setAssignee] = useState('')
  const [notes, setNotes] = useState('')
  const [links, setLinks] = useState<Ref[]>(initial)
  const existing = useAllModules().find((m) => m.system === 'tasks')
  const prioField = (existing?.fields ?? tasksFields()).find((f) => f.id === 'priority' && f.options?.length)

  const save = () => {
    if (!title.trim()) return void toast.warning('Give the task a title')
    const tm = existing ?? ensureTasksModule(ws)
    const has = (id: string) => tm.fields.some((f) => f.id === id)
    const relatedText = links.filter((l) => l.kind === 'record').map((l) => {
      const r = ctx.records.get(l.id)
      const m = r && ctx.modules.get(r.moduleId)
      return r && m ? recordTitle(m, r, ctx) : ''
    }).filter(Boolean).join(', ')
    const tf = titleField(tm)
    const data: Record<string, unknown> = { [tf?.id ?? 'title']: title.trim() }
    if (has('due') && due) data.due = due
    if (prioField) data.priority = priority
    if (has('assignee') && assignee) data.assignee = assignee
    if (has('notes') && notes.trim()) data.notes = notes.trim()
    if (has('related') && relatedText) data.related = relatedText
    const res = useRecordStore.getState().create(tm.id, data, { validate: false })
    if (!res.record) return void toast.error('Could not create the task')
    for (const l of links) if (l.kind === 'record') linkRecords(res.record.id, l.id)
    toast.success('Task created', title.trim())
    onClose()
  }

  return (
    <Modal open onClose={onClose} title="New task" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}>Create task</Button></>}>
      <div className="space-y-3.5">
        <Field label="Task" required><Input data-autofocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Follow up on the proposal" /></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Due date"><DatePicker value={due} onChange={setDue} aria-label="Due date" /></Field>
          {prioField && (
            <Field label="Priority">
              <Select value={priority} onChange={(e) => setPriority(e.target.value)}>
                {prioField.options!.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </Select>
            </Field>
          )}
          <Field label="Assignee">
            <Select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="">Unassigned</option>
              {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="Notes"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} /></Field>
        <LinksField value={links} onChange={setLinks} />
      </div>
    </Modal>
  )
}
