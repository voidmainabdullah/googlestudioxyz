import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { errorMessage } from '#/lib/api'
import { getConnector } from '#/lib/integrations'
import { resolveSyncPrefs } from '#/lib/integrations/registry'
import {
  SUPPORT_MODE_LABELS,
  TICKET_PRIORITIES,
  TICKET_PRIORITY_COLORS,
  TICKET_PRIORITY_LABELS,
  TICKET_STATUSES,
  TICKET_STATUS_COLORS,
  TICKET_STATUS_LABELS,
  type SupportMode,
  type SupportSettings,
  type Ticket,
  type TicketEvent,
  type TicketPriority,
  type TicketStatus,
} from '#/lib/integrations/support'
import { useAllModules, useRecords, useUsers, useWsId } from '#/hooks/useData'
import { integrationsApi } from '#/services/integrations/client'
import { matchContact } from '#/services/integrations/crmMatch'
import { toast } from '#/utils/toast'
import { cn } from '#/utils/id'
import { Page } from '#/components/layout/Page'
import { AppLink } from '#/components/layout/AppLink'
import { Button } from '#/components/ui/Button'
import { Drawer, Modal } from '#/components/ui/Modal'
import { Badge, EmptyState, Notice, PageHeader, Spinner } from '#/components/ui/misc'
import { Checkbox, Field, Input, SearchInput, Select, Switch, Textarea } from '#/components/ui/controls'
import { Icon } from '#/components/ui/Icon'
import { RecordChip, RecordPicker } from '#/components/integrations/RecordLink'

type SettingsData = Awaited<ReturnType<typeof integrationsApi.supportSettings>>
const SOURCES: Ticket['source'][] = ['native', 'email', 'whatsapp', 'form', 'zendesk']
const SOURCE_LABEL: Record<Ticket['source'], string> = { native: 'Zedue', email: 'Email', whatsapp: 'WhatsApp', form: 'Form', zendesk: 'Zendesk' }
const fmt = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000)
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`
}
const opts = <T extends string>(all: readonly T[], labels: Record<T, string>, any: string) => [{ value: '', label: any }, ...all.map((v) => ({ value: v, label: labels[v] }))]

function StatusBadge({ s }: { s: TicketStatus }) {
  return <Badge color={TICKET_STATUS_COLORS[s]}>{TICKET_STATUS_LABELS[s]}</Badge>
}
function PriorityBadge({ p }: { p: TicketPriority }) {
  return <Badge color={TICKET_PRIORITY_COLORS[p]}>{TICKET_PRIORITY_LABELS[p]}</Badge>
}

// ---------------------------------------------------------------- create

function CreateTicketDialog({ settings, onClose, onCreated }: { settings: SupportSettings; onClose: () => void; onCreated: (t: Ticket) => void }) {
  const users = useUsers()
  const [t, setT] = useState({ subject: '', description: '', priority: 'normal' as TicketPriority, category: '', assigneeId: '', requesterName: '', requesterEmail: '', requesterPhone: '', contactRef: null as string | null, contactLabel: null as string | null, companyRef: null as string | null, companyLabel: null as string | null })
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      const r = await integrationsApi.createTicket({ ...t, category: t.category || null, assigneeId: t.assigneeId || null, assigneeName: users.find((u) => u.id === t.assigneeId)?.name ?? null })
      toast.success(`Ticket #${r.ticket.number} created`, r.warning)
      onCreated(r.ticket)
    } catch (e) {
      toast.error('Ticket not created', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open onClose={onClose} size="lg" title="New ticket" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy || !t.subject.trim()} onClick={() => void save()}>Create ticket</Button></>}>
      <div className="space-y-4">
        <Field label="Subject" required><Input autoFocus value={t.subject} onChange={(e) => setT({ ...t, subject: e.target.value })} placeholder="e.g. Cannot log in after password reset" /></Field>
        <Field label="Description"><Textarea rows={5} value={t.description} onChange={(e) => setT({ ...t, description: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Priority"><Select value={t.priority} onChange={(e) => setT({ ...t, priority: e.target.value as TicketPriority })} items={TICKET_PRIORITIES.map((p) => ({ value: p, label: TICKET_PRIORITY_LABELS[p] }))} /></Field>
          <Field label="Category"><Select value={t.category} onChange={(e) => setT({ ...t, category: e.target.value })} items={[{ value: '', label: 'None' }, ...settings.categories.map((c) => ({ value: c, label: c }))]} /></Field>
          <Field label="Assignee"><Select value={t.assigneeId} onChange={(e) => setT({ ...t, assigneeId: e.target.value })} items={[{ value: '', label: 'Unassigned' }, ...users.map((u) => ({ value: u.id, label: u.name }))]} /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Requester name"><Input value={t.requesterName} onChange={(e) => setT({ ...t, requesterName: e.target.value })} /></Field>
          <Field label="Requester email"><Input type="email" value={t.requesterEmail} onChange={(e) => setT({ ...t, requesterEmail: e.target.value })} /></Field>
          <Field label="Requester phone"><Input value={t.requesterPhone} onChange={(e) => setT({ ...t, requesterPhone: e.target.value })} /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Contact"><RecordPicker kind="contact" value={t.contactRef} onChange={(id, label) => setT({ ...t, contactRef: id, contactLabel: label })} /></Field>
          <Field label="Company"><RecordPicker kind="company" value={t.companyRef} onChange={(id, label) => setT({ ...t, companyRef: id, companyLabel: label })} /></Field>
        </div>
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------------- settings (mode, categories, email, Zendesk sync rules)

function SettingsDialog({ data, onClose, onSaved }: { data: SettingsData; onClose: () => void; onSaved: () => void }) {
  const zdDef = getConnector('zendesk')
  const [s, setS] = useState<SupportSettings>(data.settings)
  const [cats, setCats] = useState(data.settings.categories.join(', '))
  const [prefs, setPrefs] = useState<Record<string, boolean | string>>(() => resolveSyncPrefs(zdDef?.syncOptions, {}))
  const [busy, setBusy] = useState(false)
  const [syncing, setSyncing] = useState(false)

  useEffect(() => {
    integrationsApi.connectors().then((r) => {
      const st = r.states.find((x) => x.id === 'zendesk')
      if (st) setPrefs(resolveSyncPrefs(zdDef?.syncOptions, st.syncPrefs))
    }, () => undefined)
  }, [zdDef])

  const save = async () => {
    setBusy(true)
    try {
      await integrationsApi.saveSupportSettings({ ...s, categories: cats.split(',').map((c) => c.trim()).filter(Boolean) })
      if (s.mode !== 'native') await integrationsApi.savePrefs('zendesk', prefs)
      toast.success('Support settings saved')
      onSaved()
      onClose()
    } catch (e) {
      toast.error('Settings not saved', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const syncNow = async () => {
    setSyncing(true)
    try {
      await integrationsApi.savePrefs('zendesk', prefs)
      const { report: r } = await integrationsApi.syncZendesk()
      toast.success('Zendesk sync finished', `${r.created} new, ${r.updated} updated, ${r.pushed} sent to Zendesk, ${r.comments} comments${r.conflicts ? `, ${r.conflicts} conflicts resolved` : ''}${r.errors.length ? `. ${r.errors.length} errors: ${r.errors[0]}` : ''}`)
      onSaved()
    } catch (e) {
      toast.error('Sync failed', errorMessage(e))
    } finally {
      setSyncing(false)
    }
  }

  return (
    <Modal open onClose={onClose} size="lg" title="Support settings" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void save()}>Save</Button></>}>
      <div className="space-y-5">
        <Field label="Where tickets live">
          <Select value={s.mode} onChange={(e) => setS({ ...s, mode: e.target.value as SupportMode })} items={(Object.keys(SUPPORT_MODE_LABELS) as SupportMode[]).map((m) => ({ value: m, label: SUPPORT_MODE_LABELS[m] }))} />
        </Field>
        <Field label="Categories" hint="Comma separated."><Input value={cats} onChange={(e) => setCats(e.target.value)} /></Field>
        <div className="space-y-2">
          <Switch checked={s.emailToTicket} onChange={(v) => setS({ ...s, emailToTicket: v })} label="Turn inbound email into tickets" />
          <Switch checked={s.emailReplies} onChange={(v) => setS({ ...s, emailReplies: v })} label="Email public replies to the requester by default" />
          {!data.emailActive && (s.emailToTicket || s.emailReplies) && <Notice tone="warning">No email provider is connected yet. <AppLink to="/integrations?tab=email" className="underline">Connect one</AppLink> for email tickets and replies.</Notice>}
        </div>

        {s.mode !== 'native' && (
          <div className="space-y-3 rounded-xl border border-line p-4">
            <div className="flex items-center gap-2">
              <Icon name="LifeBuoy" size={16} />
              <h3 className="flex-1 text-[14px] font-medium">Zendesk sync rules</h3>
              <Badge color={data.zendesk.connected ? '#34a853' : '#ffa800'}>{data.zendesk.connected ? 'Connected' : 'Not connected'}</Badge>
            </div>
            {!data.zendesk.connected && <Notice tone="warning">Connect Zendesk on the <AppLink to="/integrations?tab=connectors" className="underline">Integrations page</AppLink> (subdomain, agent email and API token). Until then tickets are kept in Zedue only.</Notice>}
            {data.zendesk.lastError && <Notice tone="danger">Last sync error: {data.zendesk.lastError}</Notice>}
            {(zdDef?.syncOptions ?? []).map((o) =>
              o.type === 'boolean' ? (
                <Switch key={o.id} checked={prefs[o.id] === true} onChange={(v) => setPrefs({ ...prefs, [o.id]: v })} label={o.label} />
              ) : (
                <Field key={o.id} label={o.label}>
                  <Select value={String(prefs[o.id] ?? o.default)} onChange={(e) => setPrefs({ ...prefs, [o.id]: e.target.value })} items={(o.options ?? []).map((x) => ({ value: x.value, label: x.label }))} />
                </Field>
              ),
            )}
            <div className="flex items-center gap-3">
              <Button icon="RefreshCw" disabled={!data.zendesk.connected || syncing} onClick={() => void syncNow()}>{syncing ? 'Syncing…' : 'Sync now'}</Button>
              <span className="text-xs text-muted">{data.zendesk.lastSyncAt ? `Last synced ${fmt(data.zendesk.lastSyncAt)}` : 'Not synced yet'}</span>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------------- detail

function EventRow({ e }: { e: TicketEvent }) {
  const [busy, setBusy] = useState(false)
  const download = async () => {
    setBusy(true)
    try {
      window.open((await integrationsApi.attachmentUrl(e.id)).url, '_blank', 'noopener')
    } catch (err) {
      toast.error('Attachment not available', errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  if (e.kind === 'comment' || e.kind === 'note') {
    return (
      <div className={cn('rounded-xl border p-3 text-[13px]', e.kind === 'note' ? 'border-[#ffa800]/40 bg-[#ffa800]/8' : 'border-line bg-surface')}>
        <div className="mb-1 flex items-center gap-2 text-xs text-muted">
          <span className="font-medium text-fg">{e.author ?? 'Someone'}</span>
          <span>{e.kind === 'note' ? 'internal note' : 'replied'}</span>
          <span className="ml-auto">{fmt(e.created_at)}</span>
        </div>
        <div className="whitespace-pre-wrap">{e.body}</div>
      </div>
    )
  }
  return (
    <div className="flex items-center gap-2 px-1 text-xs text-muted">
      <Icon name={e.kind === 'attachment' ? 'Paperclip' : e.kind === 'sync' ? 'RefreshCw' : e.kind === 'email' ? 'Mail' : 'Dot'} size={12} />
      {e.kind === 'attachment' && e.attachment ? <button type="button" className="font-medium text-link underline" onClick={() => void download()}>{busy ? <Spinner size={10} /> : null}{e.attachment.name}</button> : <span>{e.kind === 'created' ? `Ticket created${e.body ? ` · ${e.body}` : ''}` : e.body}</span>}
      {e.author && <span>· {e.author}</span>}
      <span className="ml-auto">{fmt(e.created_at)}</span>
    </div>
  )
}

function TicketDrawer({ id, settings, onClose, onChanged }: { id: string; settings: SupportSettings; onClose: () => void; onChanged: (t: Ticket) => void }) {
  const users = useUsers()
  const [data, setData] = useState<{ ticket: Ticket; events: TicketEvent[] } | null>(null)
  const [kind, setKind] = useState<'comment' | 'note'>('comment')
  const [body, setBody] = useState('')
  const [emailIt, setEmailIt] = useState(settings.emailReplies)
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)

  const load = useCallback(async () => {
    try {
      setData(await integrationsApi.ticket(id))
    } catch (e) {
      toast.error('Ticket could not be loaded', errorMessage(e))
    }
  }, [id])
  useEffect(() => {
    void load()
  }, [load])

  const patch = async (p: Record<string, unknown>) => {
    try {
      const r = await integrationsApi.updateTicket(id, p)
      if (r.warning) toast.info('Saved', r.warning)
      onChanged(r.ticket)
      await load()
    } catch (e) {
      toast.error('Not saved', errorMessage(e))
    }
  }
  const send = async () => {
    setBusy(true)
    try {
      const r = await integrationsApi.comment(id, { kind, body, emailRequester: kind === 'comment' && emailIt })
      for (const w of r.warnings) toast.info('Saved', w)
      setBody('')
      await load()
    } catch (e) {
      toast.error(kind === 'note' ? 'Note not saved' : 'Reply not sent', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const attach = async (file: File) => {
    try {
      await integrationsApi.attach(id, file)
      await load()
    } catch (e) {
      toast.error('Attachment not added', errorMessage(e))
    }
  }

  const t = data?.ticket
  return (
    <Drawer open onClose={onClose} width="max-w-4xl" title={t ? `#${t.number} · ${t.subject}` : 'Ticket'} subtitle={t ? `${SOURCE_LABEL[t.source]} · opened ${fmt(t.created_at)}${t.zendesk_id ? ` · Zendesk #${t.zendesk_id}` : ''}` : undefined}>
      {!t ? <div className="flex justify-center p-10"><Spinner /></div> : (
        <div className="grid gap-5 md:grid-cols-[1fr_240px]">
          <div className="min-w-0 space-y-3">
            {t.description && <div className="whitespace-pre-wrap rounded-xl border border-line bg-subtle p-3 text-[13px]">{t.description}</div>}
            {data.events.map((e) => <EventRow key={e.id} e={e} />)}
            <div className="rounded-xl border border-line p-3">
              <div className="mb-2 flex gap-1">
                {(['comment', 'note'] as const).map((k) => (
                  <button key={k} type="button" onClick={() => setKind(k)} className={cn('rounded-md px-2 py-1 text-xs font-medium', kind === k ? 'bg-subtle text-fg' : 'text-muted hover:text-fg')}>{k === 'comment' ? 'Public reply' : 'Internal note'}</button>
                ))}
              </div>
              <Textarea rows={4} value={body} onChange={(e) => setBody(e.target.value)} placeholder={kind === 'note' ? 'Only your team sees notes.' : 'Write a reply to the requester…'} />
              <div className="mt-2 flex flex-wrap items-center gap-3">
                {kind === 'comment' && t.requester_email && !t.zendesk_id && <Checkbox checked={emailIt} onChange={setEmailIt} label={`Email to ${t.requester_email}`} />}
                {kind === 'comment' && t.zendesk_id && <span className="text-xs text-muted">Sent to Zendesk, which notifies the requester.</span>}
                <input ref={fileRef} type="file" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void attach(f); e.target.value = '' }} />
                <Button size="sm" variant="ghost" icon="Paperclip" onClick={() => fileRef.current?.click()}>Attach</Button>
                <Button size="sm" variant="primary" className="ml-auto" disabled={busy || !body.trim()} onClick={() => void send()}>{kind === 'note' ? 'Add note' : 'Send reply'}</Button>
              </div>
            </div>
          </div>
          <aside className="space-y-3">
            <Field label="Status"><Select value={t.status} onChange={(e) => void patch({ status: e.target.value })} items={TICKET_STATUSES.map((s) => ({ value: s, label: TICKET_STATUS_LABELS[s] }))} /></Field>
            <Field label="Priority"><Select value={t.priority} onChange={(e) => void patch({ priority: e.target.value })} items={TICKET_PRIORITIES.map((p) => ({ value: p, label: TICKET_PRIORITY_LABELS[p] }))} /></Field>
            <Field label="Category"><Select value={t.category ?? ''} onChange={(e) => void patch({ category: e.target.value || null })} items={[{ value: '', label: 'None' }, ...[...new Set([...settings.categories, ...(t.category ? [t.category] : [])])].map((c) => ({ value: c, label: c }))]} /></Field>
            <Field label="Assignee"><Select value={t.assignee_id ?? ''} onChange={(e) => void patch({ assigneeId: e.target.value || null, assigneeName: users.find((u) => u.id === e.target.value)?.name ?? null })} items={[{ value: '', label: 'Unassigned' }, ...users.map((u) => ({ value: u.id, label: u.name }))]} /></Field>
            <Field label="Contact"><RecordPicker kind="contact" value={t.contact_ref} onChange={(cid, label) => void patch({ contactRef: cid, contactLabel: label })} /></Field>
            <Field label="Company"><RecordPicker kind="company" value={t.company_ref} onChange={(cid, label) => void patch({ companyRef: cid, companyLabel: label })} /></Field>
            <div className="space-y-1 border-t border-line pt-3 text-xs text-muted">
              {(t.requester_name || t.requester_email || t.requester_phone) && <div><span className="font-medium text-fg">Requester:</span> {[t.requester_name, t.requester_email, t.requester_phone].filter(Boolean).join(' · ')}</div>}
              <div className="flex gap-2"><RecordChip id={t.contact_ref} label={t.contact_label} kind="contact" /><RecordChip id={t.company_ref} label={t.company_label} kind="company" /></div>
              <div>First response: {t.first_response_at ? fmt(t.first_response_at) : 'not yet'}</div>
              {t.resolved_at && <div>Resolved: {fmt(t.resolved_at)}</div>}
              {t.synced_at && <div>Synced with Zendesk {ago(t.synced_at)}</div>}
            </div>
          </aside>
        </div>
      )}
    </Drawer>
  )
}

// ---------------------------------------------------------------- page

export function SupportPage() {
  const users = useUsers()
  const modules = useAllModules()
  const records = useRecords()
  const ws = useWsId()
  const [settings, setSettings] = useState<SettingsData | null>(null)
  const [tickets, setTickets] = useState<Ticket[] | null>(null)
  const [f, setF] = useState({ status: '', priority: '', category: '', assignee: '', source: '', q: '' })
  const [sel, setSel] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'new' | 'settings' | null>(null)
  const linking = useRef(false)

  const loadSettings = useCallback(() => integrationsApi.supportSettings().then(setSettings, (e) => toast.error('Support settings could not be loaded', errorMessage(e))), [])
  const load = useCallback(async () => {
    try {
      setTickets((await integrationsApi.tickets(f)).tickets)
    } catch (e) {
      setTickets((p) => p ?? [])
      toast.error('Tickets could not be loaded', errorMessage(e))
    }
  }, [f])
  useEffect(() => {
    void loadSettings()
  }, [loadSettings])
  useEffect(() => {
    const h = setTimeout(() => void load(), f.q ? 300 : 0)
    return () => clearTimeout(h)
  }, [load, f.q])

  // contacts live in the browser, so unlinked tickets are matched to contacts here by requester email / phone
  useEffect(() => {
    if (!tickets || linking.current) return
    const items = tickets.filter((t) => !t.contact_ref && (t.requester_email || t.requester_phone)).map((t) => ({ t, hit: matchContact(modules, records, users, { email: t.requester_email, phone: t.requester_phone, workspaceId: ws }) })).filter((i) => i.hit)
    if (!items.length) return
    linking.current = true
    integrationsApi
      .linkTickets(items.map(({ t, hit }) => ({ id: t.id, contactRef: hit!.contact.id, contactLabel: hit!.contact.label, companyRef: hit!.company?.id ?? null, companyLabel: hit!.company?.label ?? null })))
      .then((r) => (r.linked ? load() : undefined))
      .catch(() => undefined)
      .finally(() => (linking.current = false))
  }, [tickets, modules, records, users, ws, load])

  const counts = useMemo(() => Object.fromEntries(TICKET_STATUSES.map((s) => [s, (tickets ?? []).filter((t) => t.status === s).length])) as Record<TicketStatus, number>, [tickets])
  const s = settings?.settings
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })

  return (
    <Page title="Support" wide>
      <PageHeader
        title="Support tickets"
        icon="LifeBuoy"
        description={s ? `${SUPPORT_MODE_LABELS[s.mode]}. Tickets come from this page, inbound email, forms, WhatsApp and Zendesk.` : 'Track customer issues from every channel.'}
        actions={<><Button icon="Settings" onClick={() => setDialog('settings')} disabled={!settings}>Settings</Button><Button variant="primary" icon="Plus" onClick={() => setDialog('new')} disabled={!settings}>New ticket</Button></>}
      />
      {s && s.mode !== 'native' && settings && !settings.zendesk.connected && <div className="mb-4"><Notice tone="warning">Zendesk is selected but not connected, so tickets are kept in Zedue only. <AppLink to="/integrations?tab=connectors" className="underline">Connect Zendesk</AppLink>.</Notice></div>}

      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {TICKET_STATUSES.map((st) => (
          <button key={st} type="button" onClick={() => setF({ ...f, status: f.status === st ? '' : st })} className={cn('rounded-xl border p-3 text-left transition-colors', f.status === st ? 'border-primary bg-subtle' : 'border-line hover:bg-subtle')}>
            <div className="text-xs text-muted">{TICKET_STATUS_LABELS[st]}</div>
            <div className="text-xl font-semibold" style={{ color: TICKET_STATUS_COLORS[st] }}>{f.status && f.status !== st ? '–' : counts[st]}</div>
          </button>
        ))}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchInput value={f.q} onChange={(q) => setF({ ...f, q })} placeholder="Search subject, requester or #number" className="w-64" />
        <Select className="w-36" value={f.status} onChange={set('status')} items={opts(TICKET_STATUSES, TICKET_STATUS_LABELS, 'Any status')} />
        <Select className="w-36" value={f.priority} onChange={set('priority')} items={opts(TICKET_PRIORITIES, TICKET_PRIORITY_LABELS, 'Any priority')} />
        <Select className="w-40" value={f.category} onChange={set('category')} items={[{ value: '', label: 'Any category' }, ...(s?.categories ?? []).map((c) => ({ value: c, label: c }))]} />
        <Select className="w-40" value={f.assignee} onChange={set('assignee')} items={[{ value: '', label: 'Anyone' }, { value: '__none', label: 'Unassigned' }, ...users.map((u) => ({ value: u.id, label: u.name }))]} />
        <Select className="w-36" value={f.source} onChange={set('source')} items={opts(SOURCES, SOURCE_LABEL, 'Any source')} />
        {Object.values(f).some(Boolean) && <Button size="sm" variant="ghost" onClick={() => setF({ status: '', priority: '', category: '', assignee: '', source: '', q: '' })}>Clear</Button>}
      </div>

      {tickets === null ? <div className="flex justify-center p-10"><Spinner /></div> : tickets.length === 0 ? (
        <EmptyState icon="LifeBuoy" title={Object.values(f).some(Boolean) ? 'No tickets match these filters' : 'No tickets yet'} description="Create one, or turn on email-to-ticket and Zendesk sync in Settings." action={<Button variant="primary" icon="Plus" onClick={() => setDialog('new')}>New ticket</Button>} />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-line text-left text-xs text-muted">
                <th className="px-3 py-2 font-medium">#</th><th className="px-3 py-2 font-medium">Subject</th><th className="px-3 py-2 font-medium">Requester</th><th className="px-3 py-2 font-medium">Status</th><th className="px-3 py-2 font-medium">Priority</th><th className="px-3 py-2 font-medium">Assignee</th><th className="px-3 py-2 font-medium">Updated</th>
              </tr>
            </thead>
            <tbody>
              {tickets.map((t) => (
                <tr key={t.id} onClick={() => setSel(t.id)} className="cursor-pointer border-b border-line last:border-0 hover:bg-subtle">
                  <td className="px-3 py-2 text-muted">{t.number}</td>
                  <td className="max-w-md px-3 py-2"><div className="truncate font-medium">{t.subject}</div><div className="text-xs text-muted-2">{SOURCE_LABEL[t.source]}{t.category ? ` · ${t.category}` : ''}{t.zendesk_id ? ` · Zendesk #${t.zendesk_id}` : ''}</div></td>
                  <td className="px-3 py-2 text-muted">{t.contact_label ?? t.requester_name ?? t.requester_email ?? '—'}{t.company_label && <div className="text-xs text-muted-2">{t.company_label}</div>}</td>
                  <td className="px-3 py-2"><StatusBadge s={t.status} /></td>
                  <td className="px-3 py-2"><PriorityBadge p={t.priority} /></td>
                  <td className="px-3 py-2 text-muted">{t.assignee_name ?? 'Unassigned'}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-muted">{ago(t.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {dialog === 'new' && settings && <CreateTicketDialog settings={settings.settings} onClose={() => setDialog(null)} onCreated={(t) => { setDialog(null); void load(); setSel(t.id) }} />}
      {dialog === 'settings' && settings && <SettingsDialog data={settings} onClose={() => setDialog(null)} onSaved={() => { void loadSettings(); void load() }} />}
      {sel && settings && <TicketDrawer id={sel} settings={settings.settings} onClose={() => setSel(null)} onChanged={(t) => setTickets((p) => p?.map((x) => (x.id === t.id ? t : x)) ?? p)} />}
    </Page>
  )
}
