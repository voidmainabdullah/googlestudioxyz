import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { errorMessage } from '#/lib/api'
import { normalizePhone } from '#/lib/integrations/templating'
import { getAccessToken } from '#/genius/auth/authStore'
import { useAllModules, useRecords, useUsers, useWsId } from '#/hooks/useData'
import { integrationsApi, type Conversation, type WaMessage, type WaTemplate } from '#/services/integrations/client'
import { matchContact } from '#/services/integrations/crmMatch'
import { toast } from '#/utils/toast'
import { cn } from '#/utils/id'
import { Page } from '#/components/layout/Page'
import { AppLink } from '#/components/layout/AppLink'
import { Button, IconButton } from '#/components/ui/Button'
import { Modal } from '#/components/ui/Modal'
import { Badge, EmptyState, Notice, PageHeader, Spinner } from '#/components/ui/misc'
import { Field, Input, SearchInput, Select, Textarea } from '#/components/ui/controls'
import { Icon } from '#/components/ui/Icon'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { isLive, useConnectors } from '#/components/integrations/useConnectors'
import { RecordChip, RecordPicker } from '#/components/integrations/RecordLink'

const POLL_MS = 10_000
const WINDOW_MS = 24 * 3600_000
const time = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const STATUS_ICON: Record<WaMessage['status'], string> = { pending: 'Clock', sent: 'Check', delivered: 'CheckSquare', read: 'Eye', failed: 'AlertTriangle', received: 'Inbox' }

function MediaLink({ m }: { m: WaMessage }) {
  const [busy, setBusy] = useState(false)
  if (!m.media_id) return null
  const open = async () => {
    setBusy(true)
    try {
      const token = await getAccessToken()
      const res = await fetch(`/api/integrations/whatsapp/media/${encodeURIComponent(m.media_id!)}`, { headers: token ? { authorization: `Bearer ${token}` } : {} })
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { message?: string }).message ?? 'The media could not be loaded.')
      const url = URL.createObjectURL(await res.blob())
      window.open(url, '_blank', 'noopener')
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (e) {
      toast.error('Media not available', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return <button type="button" onClick={() => void open()} className="mt-1 inline-flex items-center gap-1 text-xs font-medium underline">{busy ? <Spinner size={10} /> : <Icon name="Paperclip" size={12} />}{m.media_name ?? m.type}</button>
}

function TemplateSender({ templates, to, onSent, onClose, contact }: { templates: WaTemplate[]; to: string; onSent: () => void; onClose: () => void; contact?: { ref: string | null; label: string | null } }) {
  const approved = templates.filter((t) => t.status === 'APPROVED')
  const [key, setKey] = useState(approved[0] ? `${approved[0].name}|${approved[0].language}` : '')
  const t = approved.find((x) => `${x.name}|${x.language}` === key)
  const body = t?.components?.find((c) => c.type === 'BODY')?.text ?? ''
  const count = Math.max(0, ...[...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])))
  const [params, setParams] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const send = async () => {
    if (!t) return
    setBusy(true)
    try {
      await integrationsApi.sendWhatsApp({ to, message: { type: 'template', name: t.name, language: t.language, bodyParams: params.slice(0, count) }, contactRef: contact?.ref, contactLabel: contact?.label })
      toast.success('Template sent')
      onSent()
      onClose()
    } catch (e) {
      toast.error('Not sent', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open onClose={onClose} title="Send an approved template" description="Templates can start a conversation at any time; free-form messages only within 24 hours of the customer’s last message." footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!t || busy} onClick={() => void send()}>{busy ? 'Sending…' : 'Send'}</Button></>}>
      {approved.length === 0 ? <Notice tone="warning">There are no approved templates yet. Create one under Integrations → WhatsApp.</Notice> : (
        <div className="space-y-3">
          <Field label="Template"><Select value={key} onChange={(e) => { setKey(e.target.value); setParams([]) }} items={approved.map((x) => ({ value: `${x.name}|${x.language}`, label: `${x.name} (${x.language})`, hint: x.category }))} /></Field>
          {body && <p className="rounded-lg bg-subtle p-3 text-[13px] text-muted">{body}</p>}
          {Array.from({ length: count }).map((_, i) => <Field key={i} label={`{{${i + 1}}}`}><Input value={params[i] ?? ''} onChange={(e) => { const p = [...params]; p[i] = e.target.value; setParams(p) }} /></Field>)}
        </div>
      )}
    </Modal>
  )
}

function NewConversation({ onClose, onStarted }: { onClose: () => void; onStarted: (to: string) => void }) {
  const [to, setTo] = useState('')
  return (
    <Modal open onClose={onClose} title="New WhatsApp conversation" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!normalizePhone(to)} onClick={() => onStarted(normalizePhone(to))}>Continue</Button></>}>
      <Field label="Phone number" hint="With country code, e.g. +44 7700 900123. A new conversation must start with an approved template."><Input autoFocus value={to} onChange={(e) => setTo(e.target.value)} placeholder="+44 7700 900123" /></Field>
    </Modal>
  )
}

export function WhatsAppInboxPage() {
  const c = useConnectors()
  const wa = c.byId('whatsapp')
  const connected = isLive(wa?.state)
  const modules = useAllModules()
  const records = useRecords()
  const users = useUsers()
  const ws = useWsId()
  const [convs, setConvs] = useState<Conversation[] | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const [draftTo, setDraftTo] = useState<string | null>(null)
  const [thread, setThread] = useState<{ conversation: Conversation; messages: WaMessage[] } | null>(null)
  const [templates, setTemplates] = useState<WaTemplate[]>([])
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<'template' | 'new' | 'link' | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const endRef = useRef<HTMLDivElement | null>(null)
  const linkPref = wa?.state?.syncPrefs.link_contacts !== false

  const loadConvs = useCallback(async () => {
    try {
      const r = await integrationsApi.conversations()
      setConvs(r.conversations)
      if (linkPref) {
        const items = r.conversations.filter((x) => !x.contact_ref).map((x) => ({ x, hit: matchContact(modules, records, users, { phone: x.wa_id, workspaceId: ws }) })).filter((i) => i.hit)
        if (items.length) {
          await integrationsApi.linkConversations(items.map(({ x, hit }) => ({ id: x.id, contactRef: hit!.contact.id, contactLabel: hit!.contact.label, companyRef: hit!.company?.id ?? null })))
          setConvs((await integrationsApi.conversations()).conversations)
        }
      }
    } catch (e) {
      setConvs((p) => p ?? [])
      toast.error('Conversations could not be loaded', errorMessage(e))
    }
  }, [linkPref, modules, records, users, ws])

  const loadThread = useCallback(async (id: string) => {
    try {
      setThread(await integrationsApi.messages(id))
    } catch (e) {
      toast.error('Messages could not be loaded', errorMessage(e))
    }
  }, [])

  useEffect(() => {
    if (!connected) return
    void loadConvs()
    integrationsApi.whatsappTemplates().then((r) => setTemplates(r.templates), () => setTemplates([]))
    const t = window.setInterval(() => void loadConvs(), POLL_MS * 3)
    return () => window.clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected])

  useEffect(() => {
    if (!sel) return setThread(null)
    void loadThread(sel)
    const t = window.setInterval(() => void loadThread(sel), POLL_MS)
    return () => window.clearInterval(t)
  }, [sel, loadThread])

  useEffect(() => endRef.current?.scrollIntoView({ block: 'end' }), [thread?.messages.length])

  const current = thread?.conversation
  const to = current?.wa_id ?? draftTo
  const windowOpen = !!current?.last_inbound_at && Date.now() - Date.parse(current.last_inbound_at) < WINDOW_MS
  const list = useMemo(() => (convs ?? []).filter((x) => !q || `${x.profile_name ?? ''} ${x.contact_label ?? ''} ${x.wa_id}`.toLowerCase().includes(q.toLowerCase())), [convs, q])

  const afterSend = async (convId?: string) => {
    await loadConvs()
    if (convId && convId !== sel) {
      setSel(convId)
      setDraftTo(null)
    } else if (sel) await loadThread(sel)
  }

  const sendText = async () => {
    if (!to || !text.trim()) return
    setBusy(true)
    try {
      const r = await integrationsApi.sendWhatsApp({ to, message: { type: 'text', text: text.trim() }, contactRef: current?.contact_ref, contactLabel: current?.contact_label })
      setText('')
      await afterSend(r.conversationId)
    } catch (e) {
      toast.error('Not sent', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const sendFile = async (file: File) => {
    if (!to) return
    setBusy(true)
    try {
      const { media } = await integrationsApi.uploadWhatsAppMedia(file)
      const r = await integrationsApi.sendWhatsApp({ to, message: { type: 'media', kind: media.kind, mediaId: media.id, mime: media.mime, filename: media.name, caption: text.trim() || undefined } })
      setText('')
      await afterSend(r.conversationId)
    } catch (e) {
      toast.error('File not sent', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  if (c.loading && !c.data) return <Page title="WhatsApp"><div className="py-10"><Spinner /></div></Page>
  return (
    <Page title="WhatsApp" wide>
      <PageHeader title="WhatsApp" icon="MessageSquare" description={wa?.state?.accountLabel ? `Business number: ${wa.state.accountLabel}` : 'Conversations with your customers on WhatsApp.'} actions={connected && <Button variant="primary" icon="Plus" onClick={() => setDialog('new')}>New conversation</Button>} />
      {wa?.state?.status === 'setup_required' ? <SetupRequired missing={wa.state.missing}>WhatsApp Business needs the Meta app configured on the server.</SetupRequired>
        : !connected ? <EmptyState icon="MessageSquare" title="WhatsApp is not connected" description="Connect your WhatsApp Business number with Meta’s Embedded Signup to send and receive messages here." action={<AppLink to="/integrations?tab=whatsapp" className="inline-flex h-8 items-center rounded-lg bg-primary px-3 text-[13px] font-medium text-white">Connect WhatsApp</AppLink>} />
        : (
          <div className="grid h-[calc(100vh-190px)] min-h-[480px] grid-cols-1 overflow-hidden rounded-xl border border-line bg-surface md:grid-cols-[320px_1fr]">
            <div className={cn('flex min-h-0 flex-col border-r border-line', (sel || draftTo) && 'hidden md:flex')}>
              <div className="border-b border-line p-2.5"><SearchInput value={q} onChange={setQ} placeholder="Search conversations" /></div>
              <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
                {convs === null ? <div className="p-4"><Spinner size={14} /></div> : list.length === 0 ? <p className="p-4 text-[13px] text-muted">No conversations yet. Messages sent to your WhatsApp number appear here.</p> : list.map((x) => (
                  <button key={x.id} type="button" onClick={() => { setSel(x.id); setDraftTo(null) }} className={cn('flex w-full items-start gap-2.5 border-b border-line px-3 py-2.5 text-left transition hover:bg-subtle', sel === x.id && 'bg-subtle')}>
                    <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-subtle text-muted"><Icon name="User" size={14} /></span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2"><span className="truncate text-[13px] font-medium">{x.contact_label ?? x.profile_name ?? `+${x.wa_id}`}</span>{x.last_message_at && <span className="shrink-0 text-[11px] text-muted-2">{time(x.last_message_at)}</span>}</span>
                      <span className="flex items-center justify-between gap-2"><span className="truncate text-xs text-muted">{x.last_preview}</span>{x.unread > 0 && <span className="rounded-full bg-primary px-1.5 text-[10px] font-semibold text-white">{x.unread}</span>}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
            <div className={cn('flex min-h-0 flex-col', !(sel || draftTo) && 'hidden md:flex')}>
              {!to ? <div className="grid flex-1 place-items-center p-6 text-center text-[13px] text-muted">Choose a conversation.</div> : (
                <>
                  <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
                    <IconButton icon="ArrowLeft" label="Back" className="md:hidden" onClick={() => { setSel(null); setDraftTo(null) }} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[14px] font-medium">{current?.contact_label ?? current?.profile_name ?? `+${to}`}</div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">+{to}{current?.contact_ref && <RecordChip id={current.contact_ref} label={current.contact_label} kind="contact" />}</div>
                    </div>
                    <Badge color={windowOpen ? '#34a853' : undefined}>{windowOpen ? '24h window open' : 'Template required'}</Badge>
                    {current && <Button size="xs" icon="Link" onClick={() => setDialog('link')}>{current.contact_ref ? 'Change link' : 'Link contact'}</Button>}
                  </div>
                  <div className="scroll-thin min-h-0 flex-1 space-y-2 overflow-y-auto bg-bg p-4">
                    {(thread?.messages ?? []).map((m) => (
                      <div key={m.id} className={cn('flex', m.direction === 'out' ? 'justify-end' : 'justify-start')}>
                        <div className={cn('max-w-[75%] rounded-xl px-3 py-2 text-[13px]', m.direction === 'out' ? 'bg-primary text-white' : 'border border-line bg-surface')}>
                          {m.template_name && <div className="mb-0.5 text-[11px] opacity-75">Template: {m.template_name}</div>}
                          {m.body && <div className="whitespace-pre-wrap break-words">{m.body}</div>}
                          <MediaLink m={m} />
                          <div className={cn('mt-1 flex items-center justify-end gap-1 text-[10px]', m.direction === 'out' ? 'text-white/75' : 'text-muted-2')}>
                            {time(m.created_at)}{m.source.startsWith('automation') && ' · auto'}
                            {m.direction === 'out' && <Icon name={STATUS_ICON[m.status]} size={11} />}
                            {m.direction === 'out' && <span>{m.status}</span>}
                          </div>
                          {m.error && <div className="mt-1 text-[11px] text-white/90">{m.error}</div>}
                        </div>
                      </div>
                    ))}
                    {!thread && draftTo && <p className="text-center text-[13px] text-muted">Start the conversation with an approved template.</p>}
                    <div ref={endRef} />
                  </div>
                  <div className="border-t border-line p-3">
                    {!windowOpen && <p className="mb-2 text-xs text-muted">The customer has not written in the last 24 hours, so WhatsApp only delivers approved templates.</p>}
                    <div className="flex items-end gap-2">
                      <IconButton icon="Paperclip" label="Attach a file" disabled={busy || !windowOpen} onClick={() => fileRef.current?.click()} />
                      <input ref={fileRef} type="file" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void sendFile(f) }} />
                      <Textarea rows={1} value={text} disabled={!windowOpen} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void sendText() } }} placeholder={windowOpen ? 'Write a message' : 'Use a template to reply'} className="min-h-9 flex-1 resize-none" />
                      <Button icon="LayoutTemplate" onClick={() => setDialog('template')}>Template</Button>
                      <Button variant="primary" icon="Send" disabled={busy || !windowOpen || !text.trim()} onClick={() => void sendText()}>Send</Button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      {dialog === 'template' && to && <TemplateSender templates={templates} to={to} contact={current ? { ref: current.contact_ref, label: current.contact_label } : undefined} onClose={() => setDialog(null)} onSent={() => void afterSend()} />}
      {dialog === 'new' && <NewConversation onClose={() => setDialog(null)} onStarted={(n) => { const existing = convs?.find((x) => x.wa_id === n); setDialog(existing ? null : 'template'); if (existing) setSel(existing.id); else { setSel(null); setDraftTo(n) } }} />}
      {dialog === 'link' && current && (
        <Modal open onClose={() => setDialog(null)} title="Link to a contact" footer={<Button onClick={() => setDialog(null)}>Done</Button>}>
          <RecordPicker kind="contact" value={current.contact_ref} onChange={async (id, label) => {
            try {
              await integrationsApi.linkConversation(current.id, { contactRef: id, contactLabel: label })
              toast.success(id ? 'Conversation linked' : 'Link removed')
              await loadThread(current.id)
              await loadConvs()
            } catch (e) {
              toast.error('Not linked', errorMessage(e))
            }
          }} />
        </Modal>
      )}
    </Page>
  )
}
