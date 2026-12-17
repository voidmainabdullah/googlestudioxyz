import { useEffect, useState } from 'react'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Field, Input, NumberInput, Select } from '#/components/ui/controls'
import { Notice, Segmented, Spinner } from '#/components/ui/misc'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { api, errorMessage } from '#/lib/api'
import { uid } from '#/utils/id'
import { confirmDialog, toast } from '#/utils/toast'
import type { PaymentLinkStatus, Ref } from '../../types'
import { balanceDue, formatMoney } from '../../billing/math'
import { deletePaymentLink, savePaymentLink, useInvoiceStore, usePaymentLinkStore, usePaymentStore } from '../../billing/store'
import { syncLinks } from '../../relations/store'
import { useWsCollection } from '../../persist'
import { useRefsOf } from '../hooks'
import { LinksField } from '../LinksField'
import { CURRENCIES } from './LineItemsEditor'
import { StatusBadge } from './StatusBadge'
import { useProviderStatus } from './useProviderStatus'

/** Create a payment link through Whop (when the server has the keys) or save a link from any provider; payments are tracked against it. */
export function PaymentLinkEditor({ paymentLinkId, invoiceId: initialInvoice, links: initialLinks, onClose }: { paymentLinkId?: string; invoiceId?: string; links: Ref[]; onClose: () => void }) {
  const existing = usePaymentLinkStore((s) => s.items.find((p) => p.id === paymentLinkId))
  const invoices = useWsCollection(useInvoiceStore)
  const payments = useWsCollection(usePaymentStore)
  const savedLinks = useRefsOf(paymentLinkId ? { kind: 'paymentLink', id: paymentLinkId } : null, 'record')
  const inv0 = invoices.find((i) => i.id === (existing?.invoiceId ?? initialInvoice))
  const [invoiceId, setInvoiceId] = useState(existing?.invoiceId ?? initialInvoice ?? '')
  const [title, setTitle] = useState(existing?.title ?? (inv0 ? `Invoice ${inv0.number}` : ''))
  const [amount, setAmount] = useState<number | ''>(existing?.amount ?? (inv0 ? balanceDue(inv0, payments) : ''))
  const [currency, setCurrency] = useState(existing?.currency ?? inv0?.currency ?? 'USD')
  const [mode, setMode] = useState<'whop' | 'manual'>(existing?.provider ?? 'whop')
  const [url, setUrl] = useState(existing?.url ?? '')
  const [links, setLinks] = useState<Ref[]>(initialLinks)
  const [busy, setBusy] = useState(false)
  const provider = useProviderStatus()
  useEffect(() => { if (paymentLinkId) setLinks(savedLinks) }, [paymentLinkId, savedLinks.length]) // eslint-disable-line react-hooks/exhaustive-deps

  const pickInvoice = (id: string) => {
    setInvoiceId(id)
    const inv = invoices.find((i) => i.id === id)
    if (inv) {
      setAmount(balanceDue(inv, payments))
      setCurrency(inv.currency)
      if (!title) setTitle(`Invoice ${inv.number}`)
    }
  }
  const whopMissing = provider.state === 'ready' ? provider.status.links.missing : provider.state === 'setup' ? provider.missing : []
  const whopReady = provider.state === 'ready' && whopMissing.length === 0

  const create = async () => {
    if (!title.trim()) return void toast.warning('Give the link a title')
    if (!(typeof amount === 'number' && amount > 0)) return void toast.warning('Enter an amount above zero')
    if (existing) {
      savePaymentLink({ ...existing, title: title.trim(), url: url.trim() || existing.url })
      syncLinks({ kind: 'paymentLink', id: existing.id }, links)
      toast.success('Payment link saved')
      return onClose()
    }
    const id = uid('pl')
    let finalUrl = url.trim()
    let providerRef: string | undefined
    if (mode === 'whop') {
      setBusy(true)
      try {
        const out = await api<{ url: string; providerRef?: string }>('/api/crm-payments', { body: { action: 'create_link', linkRef: id, title: title.trim(), amount, currency, redirectUrl: typeof window !== 'undefined' ? window.location.origin : undefined } })
        finalUrl = out.url
        providerRef = out.providerRef
      } catch (e) {
        setBusy(false)
        return void toast.error('Payment link not created', errorMessage(e))
      }
      setBusy(false)
    } else if (!/^https?:\/\//i.test(finalUrl)) return void toast.warning('Paste the full payment URL (https://…)')
    savePaymentLink({ id, title: title.trim(), amount, currency, url: finalUrl, provider: mode, providerRef, invoiceId: invoiceId || undefined, status: 'active' }, links)
    try { await navigator.clipboard.writeText(finalUrl) } catch { /* clipboard not available */ }
    toast.success('Payment link ready', 'The URL was copied to your clipboard.')
    onClose()
  }

  return (
    <Modal open onClose={onClose} title={existing ? existing.title : 'New payment link'} description="Share the link with the customer; every payment against it is tracked here and updates the invoice."
      footer={
        <>
          {existing && <Button variant="ghost" icon="Trash2" className="mr-auto" onClick={async () => { if (await confirmDialog({ title: 'Delete this payment link?', message: 'Payments already recorded are kept.', confirmLabel: 'Delete', danger: true })) { deletePaymentLink(existing.id); onClose() } }}>Delete</Button>}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy || (!existing && mode === 'whop' && !whopReady)} onClick={() => void create()}>{busy ? <Spinner size={14} /> : null}{existing ? 'Save' : mode === 'whop' ? 'Create with Whop' : 'Save link'}</Button>
        </>
      }>
      <div className="space-y-3.5">
        {existing && (
          <div className="space-y-2">
            <div className="flex items-center gap-2"><StatusBadge status={existing.status} /><span className="text-[13px] text-muted">{existing.provider === 'whop' ? 'Created with Whop' : 'External link'}</span></div>
            <div className="flex gap-2">
              <Input readOnly value={existing.url} aria-label="Payment URL" />
              <Button icon="Copy" onClick={() => void navigator.clipboard.writeText(existing.url).then(() => toast.success('Copied'))}>Copy</Button>
              <Button icon="ExternalLink" onClick={() => window.open(existing.url, '_blank', 'noopener,noreferrer')}>Open</Button>
            </div>
            <Field label="Status" className="max-w-xs">
              <Select value={existing.status} onChange={(e) => usePaymentLinkStore.getState().update(existing.id, { status: e.target.value as PaymentLinkStatus })}>
                {(['active', 'paid', 'expired', 'disabled'] as const).map((s) => <option key={s} value={s}>{s[0]!.toUpperCase() + s.slice(1)}</option>)}
              </Select>
            </Field>
          </div>
        )}
        <Field label="Title" required><Input data-autofocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Deposit for project Atlas" /></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Amount" required><NumberInput value={amount} min={0} disabled={!!existing} onChange={setAmount} /></Field>
          <Field label="Currency"><Select value={currency} disabled={!!existing} onChange={(e) => setCurrency(e.target.value)} searchable>{CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</Select></Field>
          <Field label="For invoice">
            <Select value={invoiceId} disabled={!!existing} onChange={(e) => pickInvoice(e.target.value)} searchable>
              <option value="">No invoice</option>
              {invoices.filter((i) => !i.voided).map((i) => <option key={i.id} value={i.id}>{i.number} · {formatMoney(balanceDue(i, payments), i.currency)} due</option>)}
            </Select>
          </Field>
        </div>
        {!existing && (
          <>
            <Segmented value={mode} onChange={setMode} options={[{ id: 'whop', label: 'Create with Whop', icon: 'Zap' }, { id: 'manual', label: 'Paste a link', icon: 'Link' }]} />
            {mode === 'whop' && (
              provider.state === 'loading' ? <div className="flex items-center gap-2 text-[13px] text-muted"><Spinner size={14} />Checking the payment connection…</div>
              : provider.state === 'signedOut' ? <Notice tone="info">Sign in to create Whop payment links, or paste a link from any provider.</Notice>
              : provider.state === 'error' ? <Notice tone="danger">{provider.message}</Notice>
              : whopMissing.length ? <SetupRequired missing={whopMissing}>Whop payment links need the server's Whop API key and company id. You can still paste a link from any provider.</SetupRequired>
              : <Notice tone="success">Whop is connected. Payments made through the link are recorded automatically{provider.state === 'ready' && provider.status.webhook.missing.length ? ' once the CRM payment webhook is set up' : ''}.</Notice>
            )}
            {mode === 'manual' && <Field label="Payment URL" required hint="Stripe, PayPal, Whop or any other checkout link. Record its payments with “Record payment”."><Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" /></Field>}
          </>
        )}
        <LinksField value={links} onChange={setLinks} />
      </div>
    </Modal>
  )
}
