import { useEffect, useMemo, useState } from 'react'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Field, Input, Switch, Textarea } from '#/components/ui/controls'
import { Notice, Spinner } from '#/components/ui/misc'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { api, errorMessage } from '#/lib/api'
import { missingSupabaseVars, useAuthStore } from '#/genius/auth/authStore'
import { useAllModules, useRecords } from '#/hooks/useData'
import { toast } from '#/utils/toast'
import { balanceDue, formatMoney, totals } from '../../billing/math'
import { markInvoiceSent, useInvoiceStore, usePaymentLinkStore, usePaymentStore } from '../../billing/store'
import { invoicePdf } from '../../billing/documents'
import { useWsCollection } from '../../persist'
import { contactChannels, openExternal } from '../../actions/channels'
import { useRefsOf } from '../hooks'

function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

type SendState = { state: 'loading' } | { state: 'ready' } | { state: 'setup'; missing: string[] } | { state: 'signedOut' }

/** Email an invoice with its PDF attached (Resend on the server), or open it in the user's own mail app. */
export function SendInvoiceDialog({ invoiceId, onClose }: { invoiceId: string; onClose: () => void }) {
  const inv = useInvoiceStore((s) => s.items.find((i) => i.id === invoiceId))
  const payments = useWsCollection(usePaymentStore)
  const paymentLinks = useWsCollection(usePaymentLinkStore)
  const modules = useAllModules()
  const records = useRecords()
  const linked = useRefsOf(inv ? { kind: 'invoice', id: inv.id } : null, 'record')
  const auth = useAuthStore((s) => s.status)
  const suggested = useMemo(() => {
    for (const ref of linked) {
      const r = records.find((x) => x.id === ref.id)
      const m = r && modules.find((x) => x.id === r.moduleId)
      const email = r && m ? contactChannels(m, r).email : undefined
      if (email) return email
    }
    return ''
  }, [linked, records, modules])
  const link = paymentLinks.find((p) => p.invoiceId === invoiceId && p.status === 'active')
  const [to, setTo] = useState('')
  const [cc, setCc] = useState('')
  const [subject, setSubject] = useState(inv ? `Invoice ${inv.number}${inv.title ? ` — ${inv.title}` : ''}` : '')
  const [text, setText] = useState('')
  const [attach, setAttach] = useState(true)
  const [busy, setBusy] = useState(false)
  const [send, setSend] = useState<SendState>({ state: 'loading' })

  useEffect(() => { if (!to && suggested) setTo(suggested) }, [suggested]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!inv || text) return
    const due = formatMoney(balanceDue(inv, payments), inv.currency)
    setText(`Hello,\n\nPlease find invoice ${inv.number} for ${formatMoney(totals(inv.items).total, inv.currency)} attached. The balance of ${due} is due by ${inv.dueDate}.${link ? `\n\nYou can pay online here: ${link.url}` : ''}\n\nThank you!`)
  }, [inv?.id, link?.url]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (auth === 'unconfigured') return setSend({ state: 'setup', missing: missingSupabaseVars() })
    if (auth === 'loading') return setSend({ state: 'loading' })
    if (auth !== 'signedIn') return setSend({ state: 'signedOut' })
    let live = true
    api<{ missing: string[] }>('/api/crm-send')
      .then((r) => live && setSend(r.missing.length ? { state: 'setup', missing: r.missing } : { state: 'ready' }))
      .catch(() => live && setSend({ state: 'setup', missing: ['RESEND_API_KEY', 'EMAIL_FROM'] }))
    return () => { live = false }
  }, [auth])

  if (!inv) return null
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.trim())

  const viaServer = async () => {
    if (!valid) return void toast.warning('Enter a valid email address')
    setBusy(true)
    try {
      await api('/api/crm-send', { body: { to: to.trim(), cc: cc.trim() || undefined, subject: subject.trim(), text, attachment: attach ? { filename: `Invoice ${inv.number}.pdf`, base64: toBase64(invoicePdf(inv)) } : undefined } })
      markInvoiceSent(inv.id, to.trim())
      toast.success('Invoice sent', to.trim())
      onClose()
    } catch (e) {
      toast.error('Invoice not sent', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const viaMailApp = () => {
    if (!valid) return void toast.warning('Enter a valid email address')
    const q = new URLSearchParams({ subject: subject.trim(), body: text, ...(cc.trim() ? { cc: cc.trim() } : {}) })
    openExternal(`mailto:${encodeURIComponent(to.trim())}?${q.toString().replace(/\+/g, '%20')}`)
    markInvoiceSent(inv.id, to.trim())
    toast.info('Opened in your mail app', 'Attach the PDF from Download PDF on the invoice; it is marked as sent.')
    onClose()
  }

  return (
    <Modal open onClose={onClose} title={`Send invoice ${inv.number}`}
      footer={
        <>
          <Button onClick={viaMailApp} className="mr-auto" icon="Mail">Use my mail app</Button>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon="Send" disabled={busy || send.state !== 'ready'} onClick={() => void viaServer()}>{busy ? <Spinner size={14} /> : null}Send</Button>
        </>
      }>
      <div className="space-y-3.5">
        {send.state === 'loading' && <div className="flex items-center gap-2 text-[13px] text-muted"><Spinner size={14} />Checking email setup…</div>}
        {send.state === 'setup' && <SetupRequired missing={send.missing}>Sending from Zedue needs an email provider. You can still send it from your own mail app.</SetupRequired>}
        {send.state === 'signedOut' && <Notice tone="info">Sign in to send from Zedue, or use your own mail app.</Notice>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="To" required><Input data-autofocus type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="client@company.com" /></Field>
          <Field label="Cc"><Input type="email" value={cc} onChange={(e) => setCc(e.target.value)} /></Field>
        </div>
        <Field label="Subject"><Input value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
        <Field label="Message"><Textarea value={text} onChange={(e) => setText(e.target.value)} rows={8} /></Field>
        <Switch checked={attach} onChange={setAttach} label={`Attach Invoice ${inv.number}.pdf`} />
      </div>
    </Modal>
  )
}
