import { useState } from 'react'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Field, Input, NumberInput, Select, Textarea } from '#/components/ui/controls'
import { DatePicker } from '#/components/ui/DatePicker'
import { toast } from '#/utils/toast'
import type { PaymentStatus, Ref } from '../../types'
import { balanceDue, formatMoney } from '../../billing/math'
import { recordPayment, useInvoiceStore, usePaymentLinkStore, usePaymentStore } from '../../billing/store'
import { useWsCollection } from '../../persist'
import { LinksField } from '../LinksField'
import { CURRENCIES } from './LineItemsEditor'

export const PAYMENT_METHODS = ['Card', 'Bank transfer', 'Cash', 'Cheque', 'PayPal', 'Stripe', 'Whop', 'Other']

/** Record a payment (manual tracking). Against an invoice it updates the invoice's status straight away. */
export function PaymentDialog({ invoiceId: initialInvoice, paymentLinkId, links: initialLinks, onClose }: { invoiceId?: string; paymentLinkId?: string; links: Ref[]; onClose: () => void }) {
  const invoices = useWsCollection(useInvoiceStore)
  const payments = useWsCollection(usePaymentStore)
  const link = usePaymentLinkStore((s) => s.items.find((p) => p.id === paymentLinkId))
  const startInvoice = initialInvoice ?? link?.invoiceId ?? ''
  const inv0 = invoices.find((i) => i.id === startInvoice)
  const [invoiceId, setInvoiceId] = useState(startInvoice)
  const [amount, setAmount] = useState<number | ''>(inv0 ? balanceDue(inv0, payments) : (link?.amount ?? ''))
  const [currency, setCurrency] = useState(inv0?.currency ?? link?.currency ?? 'USD')
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [method, setMethod] = useState(link?.provider === 'whop' ? 'Whop' : 'Bank transfer')
  const [reference, setReference] = useState('')
  const [status, setStatus] = useState<PaymentStatus>('succeeded')
  const [notes, setNotes] = useState('')
  const [links, setLinks] = useState<Ref[]>(initialLinks)

  const pickInvoice = (id: string) => {
    setInvoiceId(id)
    const inv = invoices.find((i) => i.id === id)
    if (inv) {
      setAmount(balanceDue(inv, payments))
      setCurrency(inv.currency)
    }
  }
  const save = () => {
    if (!(typeof amount === 'number' && amount > 0)) return void toast.warning('Enter an amount above zero')
    const p = recordPayment({ amount, currency, date, method, reference: reference.trim() || undefined, status, invoiceId: invoiceId || undefined, paymentLinkId, notes: notes.trim() || undefined }, links)
    if (p) toast.success('Payment recorded', formatMoney(p.amount, p.currency))
    onClose()
  }

  return (
    <Modal open onClose={onClose} title="Record payment" description="Payment tracking: the invoice becomes Paid, Pending or stays Unpaid from what you record here."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}>Record payment</Button></>}>
      <div className="space-y-3.5">
        <Field label="Invoice">
          <Select value={invoiceId} onChange={(e) => pickInvoice(e.target.value)} searchable>
            <option value="">Not for an invoice</option>
            {invoices.filter((i) => !i.voided).map((i) => <option key={i.id} value={i.id}>{i.number}{i.title ? ` · ${i.title}` : ''} · {formatMoney(balanceDue(i, payments), i.currency)} due</option>)}
          </Select>
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Amount" required><NumberInput value={amount} min={0} onChange={setAmount} /></Field>
          <Field label="Currency"><Select value={currency} onChange={(e) => setCurrency(e.target.value)} searchable>{CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</Select></Field>
          <Field label="Date"><DatePicker value={date} onChange={setDate} clearable={false} aria-label="Payment date" /></Field>
          <Field label="Method"><Select value={method} onChange={(e) => setMethod(e.target.value)}>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}</Select></Field>
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value as PaymentStatus)}>
              <option value="succeeded">Succeeded (received)</option>
              <option value="pending">Pending (in progress)</option>
              <option value="failed">Failed</option>
              <option value="refunded">Refunded</option>
            </Select>
          </Field>
          <Field label="Reference"><Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Transfer id, cheque no." /></Field>
        </div>
        <Field label="Notes"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} /></Field>
        <LinksField value={links} onChange={setLinks} label="Also link to" />
      </div>
    </Modal>
  )
}
