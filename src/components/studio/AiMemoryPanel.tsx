import { useState } from 'react'
import { Brain, Pencil, Pin, Trash2 } from 'lucide-react'
import type { ID } from '#/types'
import { useAiMemoryStore } from '#/genius/state/aiMemoryStore'
import { emptyUserMemory, looksSecret, type MemoryEntry, type MemoryKind } from '#/genius/ai/user-memory'
import { Button } from '#/components/ui/Button'
import { confirmDialog, toast } from '#/utils/toast'
import { cn } from '#/utils/id'

const KIND_LABEL: Record<MemoryKind, string> = {
  module: 'Module', alias: 'Naming', meeting: 'Meetings', timezone: 'Timezone', tone: 'Email tone', contact: 'Contact', preference: 'Preference', fact: 'Note',
}

/**
 * What the AI remembers about this workspace for the signed-in person: the facts it learned (each can be edited or forgotten),
 * a note the person adds themselves, and a one-line summary of the workspace index it keeps instead of re-reading everything.
 */
export function AiMemoryPanel({ workspaceId }: { workspaceId: ID }) {
  const mem = useAiMemoryStore((s) => s.byWs[workspaceId]) ?? emptyUserMemory()
  const store = useAiMemoryStore.getState
  const [note, setNote] = useState('')
  const entries = [...mem.entries].sort((a, b) => (b.at > a.at ? 1 : -1))
  const records = mem.index.modules.reduce((n, m) => n + m.count, 0)

  const add = () => {
    const t = note.trim()
    if (!t) return
    if (looksSecret(t)) { toast.warning('Not saved', 'That looks like a password, key or card number. The AI memory never keeps those.'); return }
    store().remember(workspaceId, [{ kind: 'preference', key: t.slice(0, 40), text: t, pinned: true }])
    setNote('')
  }
  const clearAll = async () => {
    if (!(await confirmDialog({ title: 'Clear AI memory', message: 'The AI forgets every fact and preference it learned in this workspace. Your data is not touched.', confirmLabel: 'Clear all', danger: true }))) return
    store().clear(workspaceId)
  }

  return (
    <div className="space-y-2 p-1">
      <div className="flex items-center gap-2 px-1.5 pt-1">
        <Brain size={14} className="text-link" aria-hidden />
        <span className="text-[13px] font-medium">AI memory</span>
        <span className="ml-auto text-[11px] text-muted tabular-nums">{entries.length} {entries.length === 1 ? 'fact' : 'facts'}</span>
      </div>
      <p className="px-1.5 text-[11.5px] leading-snug text-muted">
        Only the facts that match a request are sent with it. Knows {mem.index.modules.length} module{mem.index.modules.length === 1 ? '' : 's'} and {records} record{records === 1 ? '' : 's'} by name and count, never their contents.
      </p>
      <ul className="scroll-thin max-h-72 space-y-0.5 overflow-y-auto" aria-label="Remembered facts">
        {entries.length === 0 && <li className="px-1.5 py-3 text-center text-[12px] text-muted-2">Nothing remembered yet. Facts appear here after the AI completes something for you.</li>}
        {entries.map((e) => <EntryRow key={e.id} entry={e} onSave={(t) => store().edit(workspaceId, e.id, t)} onDelete={() => store().forget(workspaceId, e.id)} />)}
      </ul>
      <form className="flex gap-1.5 px-1" onSubmit={(e) => { e.preventDefault(); add() }}>
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={160} placeholder="Add something to remember…" aria-label="Add something to remember"
          className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-[12.5px] focus:border-primary focus:outline-none" />
        <Button size="sm" type="submit" disabled={!note.trim()}>Add</Button>
      </form>
      {entries.length > 0 && (
        <div className="flex justify-end px-1 pb-1">
          <button type="button" onClick={() => void clearAll()} className="text-[12px] text-danger hover:underline">Clear all</button>
        </div>
      )}
    </div>
  )
}

function EntryRow({ entry, onSave, onDelete }: { entry: MemoryEntry; onSave: (text: string) => void; onDelete: () => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const save = () => {
    const t = (draft ?? '').trim()
    setDraft(null)
    if (!t || t === entry.text) return
    if (looksSecret(t)) { toast.warning('Not saved', 'That looks like a password, key or card number. The AI memory never keeps those.'); return }
    onSave(t)
  }
  return (
    <li className="group/mem flex items-start gap-2 rounded-lg px-1.5 py-1 hover:bg-subtle">
      <span className="mt-0.5 w-16 shrink-0 truncate text-[10.5px] font-medium tracking-wide text-muted-2 uppercase">{KIND_LABEL[entry.kind] ?? entry.kind}</span>
      {draft !== null ? (
        <input autoFocus value={draft} maxLength={160} aria-label="Edit remembered fact" onChange={(e) => setDraft(e.target.value)} onBlur={save}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save() } else if (e.key === 'Escape') { e.preventDefault(); setDraft(null) } }}
          className="h-6 min-w-0 flex-1 rounded border border-primary bg-app px-1 text-[12.5px] focus:outline-none" />
      ) : (
        <button type="button" onClick={() => setDraft(entry.text)} title="Click to edit" className="min-w-0 flex-1 text-left text-[12.5px] leading-snug break-words">
          {entry.text}
          {entry.pinned && <Pin size={10} className="ml-1 inline text-muted-2" aria-label="Kept" />}
        </button>
      )}
      <span className={cn('flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/mem:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100', draft !== null && 'hidden')}>
        <button type="button" aria-label="Edit" onClick={() => setDraft(entry.text)} className="rounded p-0.5 text-muted hover:text-fg"><Pencil size={12} /></button>
        <button type="button" aria-label="Forget" onClick={onDelete} className="rounded p-0.5 text-muted hover:text-danger"><Trash2 size={12} /></button>
      </span>
    </li>
  )
}
