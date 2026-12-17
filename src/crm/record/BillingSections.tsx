import { useMemo } from 'react'
import { format } from 'date-fns'
import { X } from 'lucide-react'
import { Button } from '#/components/ui/Button'
import { Icon } from '#/components/ui/Icon'
import { confirmDialog } from '#/utils/toast'
import type { Ref } from '../types'
import { balanceDue, formatMoney, invoiceStatus, quoteStatus, totals } from '../billing/math'
import { useContractStore, useInvoiceStore, usePaymentLinkStore, usePaymentStore, useProductStore, useQuoteStore } from '../billing/store'
import { useWsCollection } from '../persist'
import { dissociate } from '../relations/store'
import { openCrmDialog } from '../actions/dialogs'
import { useIdsLinkedTo } from '../components/hooks'
import { StatusBadge } from '../components/billing/StatusBadge'
import { LinkedDocs } from '../components/documents/LinkedDocs'
import { Empty, SectionCard, SectionRow } from './SectionCard'

const day = (iso: string | undefined) => (iso ? format(new Date(`${iso.slice(0, 10)}T00:00:00`), 'MMM d, yyyy') : '')

/** Billing objects linked to the record (and, for contacts / companies, to their deals). `self` is what new objects link to. */
export function useBillingScope(scope: Ref[]) {
  const invoices = useWsCollection(useInvoiceStore)
  const quotes = useWsCollection(useQuoteStore)
  const contracts = useWsCollection(useContractStore)
  const products = useWsCollection(useProductStore)
  const paymentLinks = useWsCollection(usePaymentLinkStore)
  const payments = useWsCollection(usePaymentStore)
  const invIds = useIdsLinkedTo(scope, 'invoice')
  const quoteIds = useIdsLinkedTo(scope, 'quote')
  const contractIds = useIdsLinkedTo(scope, 'contract')
  const productIds = useIdsLinkedTo(scope, 'product')
  const linkIds = useIdsLinkedTo(scope, 'paymentLink')
  const payIds = useIdsLinkedTo(scope, 'payment')
  return useMemo(() => {
    const inv = invoices.filter((i) => invIds.has(i.id)).sort((a, b) => b.issueDate.localeCompare(a.issueDate))
    const invSet = new Set(inv.map((i) => i.id))
    return {
      invoices: inv,
      quotes: quotes.filter((q) => quoteIds.has(q.id)).sort((a, b) => b.issueDate.localeCompare(a.issueDate)),
      contracts: contracts.filter((c) => contractIds.has(c.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      products: products.filter((p) => productIds.has(p.id)),
      paymentLinks: paymentLinks.filter((l) => linkIds.has(l.id) || (l.invoiceId && invSet.has(l.invoiceId))).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      payments: payments.filter((p) => payIds.has(p.id) || (p.invoiceId && invSet.has(p.invoiceId))).sort((a, b) => b.date.localeCompare(a.date)),
      allPayments: payments,
    }
  }, [invoices, quotes, contracts, products, paymentLinks, payments, invIds, quoteIds, contractIds, productIds, linkIds, payIds])
}

type Scope = ReturnType<typeof useBillingScope>

export function ProductsSection({ self, data, canEdit }: { self: Ref; data: Scope; canEdit: boolean }) {
  const unlink = async (id: string, name: string) => {
    if (await confirmDialog({ title: `Unlink ${name}?`, message: 'The product stays in your catalogue.', confirmLabel: 'Unlink' })) dissociate({ kind: 'product', id }, self)
  }
  return (
    <SectionCard id="sec-products" title="Products" icon="Package" count={data.products.length} actions={canEdit && <Button size="xs" variant="ghost" icon="Plus" onClick={() => openCrmDialog({ type: 'product', links: [self] })}>Add</Button>}>
      {data.products.length === 0 ? <Empty>No products linked.</Empty> : (
        <ul className="-mx-2 space-y-0.5">
          {data.products.map((p) => (
            <SectionRow key={p.id} icon={<Icon name="Package" size={14} />} color="#f97316" title={p.name} meta={p.description || p.sku} onClick={() => openCrmDialog({ type: 'product', productId: p.id, links: [] })}
              right={<><span className="tabular-nums">{formatMoney(p.price, p.currency)}{p.unit ? ` / ${p.unit}` : ''}</span>{canEdit && <span role="button" tabIndex={0} aria-label={`Unlink ${p.name}`} onClick={(e) => { e.stopPropagation(); void unlink(p.id, p.name) }} className="rounded p-1 text-muted hover:bg-danger/10 hover:text-danger"><X size={13} /></span>}</>} />
          ))}
        </ul>
      )}
    </SectionCard>
  )
}

export function QuotesSection({ self, data, canEdit }: { self: Ref; data: Scope; canEdit: boolean }) {
  return (
    <SectionCard id="sec-quotes" title="Quotes" icon="Receipt" count={data.quotes.length} actions={canEdit && <Button size="xs" variant="ghost" icon="Plus" onClick={() => openCrmDialog({ type: 'quote', links: [self] })}>New</Button>}>
      {data.quotes.length === 0 ? <Empty>No quotes yet.</Empty> : (
        <ul className="-mx-2 space-y-0.5">
          {data.quotes.map((q) => (
            <SectionRow key={q.id} icon={<Icon name="Receipt" size={14} />} color="#0ea5e9" title={`${q.number}${q.title ? ` · ${q.title}` : ''}`} meta={`Valid until ${day(q.validUntil)}`} onClick={() => openCrmDialog({ type: 'quote', quoteId: q.id, links: [] })}
              right={<><span className="tabular-nums">{formatMoney(totals(q.items).total, q.currency)}</span><StatusBadge status={quoteStatus(q)} /></>} />
          ))}
        </ul>
      )}
    </SectionCard>
  )
}

export function InvoicesSection({ self, data, canEdit }: { self: Ref; data: Scope; canEdit: boolean }) {
  const due = data.invoices.reduce((n, i) => (i.voided || !i.issued ? n : n + balanceDue(i, data.allPayments)), 0)
  const cur = data.invoices[0]?.currency ?? 'USD'
  return (
    <SectionCard id="sec-invoices" title="Invoices" icon="FileSpreadsheet" count={data.invoices.length}
      actions={<>{due > 0 && <span className="mr-1 text-xs text-muted">{formatMoney(due, cur)} due</span>}{canEdit && <Button size="xs" variant="ghost" icon="Plus" onClick={() => openCrmDialog({ type: 'invoice', links: [self] })}>New</Button>}</>}>
      {data.invoices.length === 0 ? <Empty>No invoices yet.</Empty> : (
        <ul className="-mx-2 space-y-0.5">
          {data.invoices.map((i) => (
            <SectionRow key={i.id} icon={<Icon name="FileSpreadsheet" size={14} />} color="#22c55e" title={`${i.number}${i.title ? ` · ${i.title}` : ''}`} meta={`Issued ${day(i.issueDate)} · due ${day(i.dueDate)}`} onClick={() => openCrmDialog({ type: 'invoice', invoiceId: i.id, links: [] })}
              right={<><span className="tabular-nums">{formatMoney(totals(i.items).total, i.currency)}</span><StatusBadge status={invoiceStatus(i, data.allPayments)} /></>} />
          ))}
        </ul>
      )}
    </SectionCard>
  )
}

export function PaymentsSection({ self, data, canEdit }: { self: Ref; data: Scope; canEdit: boolean }) {
  const received = data.payments.filter((p) => p.status === 'succeeded')
  const cur = received[0]?.currency ?? 'USD'
  return (
    <SectionCard id="sec-payments" title="Payments" icon="Banknote" count={data.payments.length + data.paymentLinks.length}
      actions={<>{received.length > 0 && <span className="mr-1 text-xs text-muted">{formatMoney(received.reduce((n, p) => n + p.amount, 0), cur)} received</span>}{canEdit && <><Button size="xs" variant="ghost" icon="Link" onClick={() => openCrmDialog({ type: 'paymentLink', links: [self] })}>Link</Button><Button size="xs" variant="ghost" icon="Plus" onClick={() => openCrmDialog({ type: 'payment', links: [self] })}>Record</Button></>}</>}>
      {data.payments.length + data.paymentLinks.length === 0 ? <Empty>No payments or payment links yet.</Empty> : (
        <ul className="-mx-2 space-y-0.5">
          {data.paymentLinks.map((l) => (
            <SectionRow key={l.id} icon={<Icon name="Link" size={14} />} color="#6366f1" title={l.title} meta={`Payment link · ${l.provider === 'whop' ? 'Whop' : 'external'}`} onClick={() => openCrmDialog({ type: 'paymentLink', paymentLinkId: l.id, links: [] })}
              right={<><span className="tabular-nums">{formatMoney(l.amount, l.currency)}</span><StatusBadge status={l.status} /></>} />
          ))}
          {data.payments.map((p) => (
            <SectionRow key={p.id} icon={<Icon name="Banknote" size={14} />} color="#16a34a" title={`${formatMoney(p.amount, p.currency)} · ${p.method}`} meta={`${day(p.date)}${p.reference ? ` · ${p.reference}` : ''}${p.source ? ` · via ${p.source.provider}` : ''}`}
              right={<StatusBadge status={p.status} />} />
          ))}
        </ul>
      )}
    </SectionCard>
  )
}

export function ContractsSection({ self, data, canEdit }: { self: Ref; data: Scope; canEdit: boolean }) {
  return (
    <SectionCard id="sec-contracts" title="Contracts" icon="PenLine" count={data.contracts.length} actions={canEdit && <Button size="xs" variant="ghost" icon="Plus" onClick={() => openCrmDialog({ type: 'contract', links: [self] })}>New</Button>}>
      {data.contracts.length === 0 ? <Empty>No contracts yet.</Empty> : (
        <ul className="-mx-2 space-y-0.5">
          {data.contracts.map((c) => (
            <SectionRow key={c.id} icon={<Icon name="PenLine" size={14} />} color="#a855f7" title={c.title} meta={[c.startDate && `From ${day(c.startDate)}`, c.endDate && `to ${day(c.endDate)}`].filter(Boolean).join(' ') || undefined} onClick={() => openCrmDialog({ type: 'contract', contractId: c.id, links: [] })}
              right={<>{c.value !== undefined && <span className="tabular-nums">{formatMoney(c.value, c.currency)}</span>}<StatusBadge status={c.status} /></>} />
          ))}
        </ul>
      )}
    </SectionCard>
  )
}

/** Documents linked to the record, plus the files of its invoices, quotes and contracts (generated PDFs, signed copies). */
export function DocumentsSection({ self, scope, data, canEdit }: { self: Ref; scope: Ref[]; data: Scope; canEdit: boolean }) {
  const refs = useMemo(() => [
    ...scope,
    ...data.invoices.map((i) => ({ kind: 'invoice', id: i.id })),
    ...data.quotes.map((q) => ({ kind: 'quote', id: q.id })),
    ...data.contracts.map((c) => ({ kind: 'contract', id: c.id })),
  ], [scope, data.invoices, data.quotes, data.contracts])
  const ids = useIdsLinkedTo(refs, 'document')
  return (
    <SectionCard id="sec-documents" title="Documents" icon="FolderOpen" count={ids.size} actions={canEdit && <Button size="xs" variant="ghost" icon="Upload" onClick={() => openCrmDialog({ type: 'document', links: [self] })}>Upload</Button>}>
      <LinkedDocs refs={refs} uploadLinks={[self]} unlinkRefs={[self]} canUpload={canEdit} emptyText="No documents yet. Invoice, quote and contract files show here too." />
    </SectionCard>
  )
}
