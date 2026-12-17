import { useEffect, useState } from 'react'
import { format } from 'date-fns'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Field, Input, Select, Textarea } from '#/components/ui/controls'
import { DatePicker } from '#/components/ui/DatePicker'
import { Menu } from '#/components/ui/Popover'
import { Notice } from '#/components/ui/misc'
import { confirmDialog, toast } from '#/utils/toast'
import type { Invoice, Ref } from '../../types'
import { balanceDue, formatMoney, invoiceStatus, paidAmount, totals } from '../../billing/math'
import { blankInvoice, deleteInvoice, saveInvoice, useInvoiceStore, usePaymentStore } from '../../billing/store'
import { downloadBytes, fileBillingPdf, invoicePdf } from '../../billing/documents'
import { syncLinks } from '../../relations/store'
import { useWsCollection } from '../../persist'
import { openCrmDialog } from '../../actions/dialogs'
import { useRefsOf } from '../hooks'
import { LinksField } from '../LinksField'
import { CURRENCIES, LineItemsEditor } from './LineItemsEditor'
import { StatusBadge } from './StatusBadge'

type Draft = Omit<Invoice, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'> & { id?: string }

export function InvoiceEditor({ invoiceId, links: initialLinks, onClose }: { invoiceId?: string; links: Ref[]; onClose: () => void }) {
  const existing = useInvoiceStore((s) => s.items.find((i) => i.id === invoiceId))
  const payments = useWsCollection(usePaymentStore)
  const savedLinks = useRefsOf(invoiceId ? { kind: 'invoice', id: invoiceId } : null, 'record')
  const [draft, setDraft] = useState<Draft>(() => (existing ? { ...existing } : blankInvoice()))
  const [links, setLinks] = useState<Ref[]>(initialLinks)
  useEffect(() => { if (invoiceId) setLinks(savedLinks) }, [invoiceId, savedLinks.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }))
  const status = existing ? invoiceStatus(existing, payments) : draft.issued ? 'unpaid' : 'draft'
  const paid = existing ? paidAmount(existing.id, payments) : 0
  const locked = status === 'paid' || status === 'void'
  const myPayments = existing ? payments.filter((p) => p.invoiceId === existing.id) : []

  const persist = (issue?: boolean): Invoice | null => {
    if (!draft.number.trim()) { toast.warning('The invoice needs a number'); return null }
    if (!draft.items.some((li) => li.description.trim() || li.unitPrice)) { toast.warning('Add at least one line item'); return null }
    const inv = saveInvoice({ ...draft, issued: issue ?? draft.issued }, existing ? [] : links)
    if (existing) syncLinks({ kind: 'invoice', id: inv.id }, links)
    setDraft({ ...inv })
    return inv
  }
  const save = (issue?: boolean) => {
    const inv = persist(issue)
    if (inv) {
      toast.success(existing ? 'Invoice saved' : issue ? 'Invoice issued' : 'Draft saved', inv.number)
      onClose()
    }
  }
  const then = (fn: (inv: Invoice) => void) => () => {
    const inv = existing && locked ? existing : persist()
    if (inv) fn(inv)
  }

  return (
    <Modal open onClose={onClose} size="xl"
      title={existing ? `Invoice ${existing.number}` : 'New invoice'}
      description={existing ? `${formatMoney(totals(existing.items).total, existing.currency)} · ${paid ? `${formatMoney(paid, existing.currency)} paid · ` : ''}balance ${formatMoney(balanceDue(existing, payments), existing.currency)}` : 'Line items, tax and due date. Status follows the payments you record.'}
      footer={
        <>
          {existing && (
            <Menu
              align="left"
              width={230}
              items={[
                { label: 'Record payment', icon: 'Banknote', disabled: status === 'void', onClick: then((inv) => openCrmDialog({ type: 'payment', links: [], invoiceId: inv.id })) },
                { label: 'Create payment link', icon: 'Link', disabled: locked, onClick: then((inv) => openCrmDialog({ type: 'paymentLink', links: [], invoiceId: inv.id })) },
                { label: 'Send invoice', icon: 'Send', disabled: status === 'void', onClick: then((inv) => openCrmDialog({ type: 'sendInvoice', invoiceId: inv.id })) },
                { divider: true },
                { label: 'Download PDF', icon: 'Download', onClick: then((inv) => downloadBytes(invoicePdf(inv), `Invoice ${inv.number}.pdf`)) },
                { label: 'Save PDF to documents', icon: 'FileDown', onClick: then((inv) => void fileBillingPdf('invoice', inv).then((d) => d && toast.success('Saved to documents', d.name))) },
                { divider: true },
                { label: existing.voided ? 'Restore invoice' : 'Void invoice', icon: existing.voided ? 'RotateCcw' : 'Ban', onClick: async () => {
                  if (!existing.voided && !(await confirmDialog({ title: 'Void this invoice?', message: 'It stays on record but no longer counts as owed.', confirmLabel: 'Void', danger: true }))) return
                  useInvoiceStore.getState().update(existing.id, { voided: !existing.voided })
                } },
                { label: 'Delete invoice', icon: 'Trash2', danger: true, onClick: async () => {
                  if (myPayments.length) return void toast.warning('This invoice has payments', 'Void it instead, or delete its payments first.')
                  if (!(await confirmDialog({ title: `Delete invoice ${existing.number}?`, message: 'This cannot be undone.', confirmLabel: 'Delete', danger: true }))) return
                  deleteInvoice(existing.id)
                  onClose()
                } },
              ]}
              trigger={({ toggle, ref }) => <Button ref={ref} onClick={toggle} icon="MoreHorizontal" className="mr-auto">More</Button>}
            />
          )}
          <Button onClick={onClose}>Cancel</Button>
          {(!existing || !existing.issued) && <Button onClick={() => save(false)}>Save draft</Button>}
          <Button variant="primary" onClick={() => save(true)} disabled={locked}>{existing?.issued ? 'Save' : 'Save & issue'}</Button>
        </>
      }>
      <div className="space-y-4">
        {existing && <div className="flex items-center gap-2 text-[13px]"><StatusBadge status={status} />{existing.sentAt && <span className="text-muted">Sent to {existing.sentTo} on {format(new Date(existing.sentAt), 'MMM d, yyyy')}</span>}</div>}
        {locked && <Notice tone="info">{status === 'paid' ? 'This invoice is paid, so its amounts are locked. Void it to make changes.' : 'This invoice is void.'}</Notice>}
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Number" required><Input value={draft.number} disabled={locked} onChange={(e) => set({ number: e.target.value })} /></Field>
          <Field label="Currency"><Select value={draft.currency} disabled={locked} onChange={(e) => set({ currency: e.target.value })} searchable>{CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</Select></Field>
          <Field label="Issue date"><DatePicker value={draft.issueDate} disabled={locked} onChange={(v) => set({ issueDate: v })} clearable={false} aria-label="Issue date" /></Field>
          <Field label="Due date"><DatePicker value={draft.dueDate} disabled={locked} onChange={(v) => set({ dueDate: v })} clearable={false} aria-label="Due date" /></Field>
        </div>
        <Field label="Title"><Input value={draft.title ?? ''} disabled={locked} onChange={(e) => set({ title: e.target.value })} placeholder="e.g. Website redesign — phase 1" /></Field>
        <LineItemsEditor items={draft.items} currency={draft.currency} disabled={locked} onChange={(items) => set({ items })} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Notes"><Textarea value={draft.notes ?? ''} onChange={(e) => set({ notes: e.target.value })} rows={3} placeholder="Shown on the invoice" /></Field>
          <Field label="Payment terms"><Textarea value={draft.terms ?? ''} onChange={(e) => set({ terms: e.target.value })} rows={3} placeholder="Payment due within 14 days…" /></Field>
        </div>
        <LinksField value={links} onChange={setLinks} />
        {myPayments.length > 0 && (
          <div>
            <div className="mb-1.5 text-[13px] font-medium">Payments</div>
            <ul className="divide-y divide-line rounded-lg border border-line text-[13px]">
              {myPayments.map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-3 py-2">
                  <StatusBadge status={p.status} />
                  <span className="flex-1">{format(new Date(`${p.date.slice(0, 10)}T00:00:00`), 'MMM d, yyyy')} · {p.method}{p.reference ? ` · ${p.reference}` : ''}{p.source ? ` · via ${p.source.provider}` : ''}</span>
                  <span className="tabular-nums">{formatMoney(p.amount, p.currency)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Modal>
  )
}
