import { useMemo, useState, type ReactNode } from 'react'
import { format } from 'date-fns'
import { usePerms } from '#/hooks/useData'
import { Page } from '#/components/layout/Page'
import { Button } from '#/components/ui/Button'
import { SearchInput } from '#/components/ui/controls'
import { EmptyState, PageHeader } from '#/components/ui/misc'
import { cn } from '#/utils/id'
import type { Ref } from '../types'
import { balanceDue, formatMoney, invoiceStatus, quoteStatus, statusLabel, totals } from '../billing/math'
import { useContractStore, useInvoiceStore, usePaymentLinkStore, usePaymentStore, useProductStore, useQuoteStore } from '../billing/store'
import { useWsCollection } from '../persist'
import { openCrmDialog, type CrmDialog } from '../actions/dialogs'
import { useRefsOf } from '../components/hooks'
import { RecordChip } from '../components/RecordChip'
import { StatusBadge } from '../components/billing/StatusBadge'

const day = (iso: string | undefined) => (iso ? format(new Date(`${iso.slice(0, 10)}T00:00:00`), 'MMM d, yyyy') : '—')

/** The contacts / companies / deals one billing object is linked to, as clickable chips. */
function LinkedTo({ refKind, id }: { refKind: string; id: string }) {
  const ref = useMemo<Ref>(() => ({ kind: refKind, id }), [refKind, id])
  const recs = useRefsOf(ref, 'record')
  if (!recs.length) return <span className="text-xs text-muted">—</span>
  return <span className="flex flex-wrap gap-1">{recs.slice(0, 3).map((r) => <RecordChip key={r.id} recordId={r.id} />)}{recs.length > 3 && <span className="text-xs text-muted">+{recs.length - 3}</span>}</span>
}

interface Column<T> { label: string; render: (row: T) => ReactNode; align?: 'right'; className?: string }

function ListPage<T extends { id: string }>({ title, icon, description, rows, columns, search, statuses, statusOf, onOpen, create, emptyText, summary }: {
  title: string
  icon: string
  description: string
  rows: T[]
  columns: Column<T>[]
  search: (row: T) => string
  statuses?: string[]
  statusOf?: (row: T) => string
  onOpen: (row: T) => void
  create?: { label: string; dialog: CrmDialog }
  emptyText: string
  summary?: ReactNode
}) {
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('all')
  const shown = rows.filter((r) => (!q || search(r).toLowerCase().includes(q.toLowerCase())) && (status === 'all' || statusOf?.(r) === status))
  return (
    <Page title={title}>
      <PageHeader title={title} icon={icon} description={description} actions={create && <Button variant="primary" icon="Plus" onClick={() => openCrmDialog(create.dialog)}>{create.label}</Button>} />
      {summary}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchInput value={q} onChange={setQ} placeholder={`Search ${title.toLowerCase()}…`} className="w-full max-w-xs" />
        {statuses && statusOf && (
          <div className="flex flex-wrap gap-1">
            {['all', ...statuses].map((s) => {
              const n = s === 'all' ? rows.length : rows.filter((r) => statusOf(r) === s).length
              if (s !== 'all' && n === 0) return null
              return <button key={s} type="button" onClick={() => setStatus(s)} className={cn('rounded-full border px-2.5 py-1 text-xs font-medium', status === s ? 'border-primary bg-primary/10 text-fg' : 'border-line text-muted hover:text-fg')}>{s === 'all' ? 'All' : statusLabel(s)} <span className="opacity-70 tabular-nums">{n}</span></button>
            })}
          </div>
        )}
      </div>
      {rows.length === 0 ? (
        <EmptyState icon={icon} title={`No ${title.toLowerCase()} yet`} description={emptyText} action={create && <Button icon="Plus" onClick={() => openCrmDialog(create.dialog)}>{create.label}</Button>} />
      ) : (
        <div className="scroll-thin overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full text-[13px]">
            <thead><tr className="text-left text-xs text-muted">{columns.map((c) => <th key={c.label} className={cn('px-3 py-2 font-medium', c.align === 'right' && 'text-right')}>{c.label}</th>)}</tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="cursor-pointer border-t border-line hover:bg-subtle" onClick={() => onOpen(r)}>
                  {columns.map((c) => <td key={c.label} className={cn('px-3 py-2', c.align === 'right' && 'text-right tabular-nums', c.className)}>{c.render(r)}</td>)}
                </tr>
              ))}
              {shown.length === 0 && <tr><td colSpan={columns.length} className="px-3 py-6 text-center text-muted">Nothing matches.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  )
}

/** Stops row clicks when the cell holds its own links. */
const Stop = ({ children }: { children: ReactNode }) => <span onClick={(e) => e.stopPropagation()}>{children}</span>

export function ProductsPage() {
  const rows = useWsCollection(useProductStore).slice().sort((a, b) => a.name.localeCompare(b.name))
  const canCreate = usePerms().can('createRecords')
  return (
    <ListPage title="Products" icon="Package" description="Your catalogue. Link products to companies and deals, and add them to quotes and invoices." rows={rows}
      search={(p) => `${p.name} ${p.description ?? ''} ${p.sku ?? ''}`} statuses={['active', 'archived']} statusOf={(p) => (p.active ? 'active' : 'archived')}
      onOpen={(p) => openCrmDialog({ type: 'product', productId: p.id, links: [] })} create={canCreate ? { label: 'New product', dialog: { type: 'product', links: [] } } : undefined}
      emptyText="Add the products and services you sell, with a price."
      columns={[
        { label: 'Name', render: (p) => <span className="font-medium">{p.name}</span> },
        { label: 'Description', render: (p) => <span className="line-clamp-1 text-muted">{p.description || '—'}</span> },
        { label: 'SKU', render: (p) => p.sku || '—' },
        { label: 'Price', align: 'right', render: (p) => `${formatMoney(p.price, p.currency)}${p.unit ? ` / ${p.unit}` : ''}` },
        { label: 'Linked to', render: (p) => <Stop><LinkedTo refKind="product" id={p.id} /></Stop> },
        { label: 'Status', render: (p) => <StatusBadge status={p.active ? 'active' : 'disabled'} /> },
      ]} />
  )
}

const INVOICE_STATUSES = ['draft', 'unpaid', 'pending', 'overdue', 'paid', 'void']

export function InvoicesPage() {
  const invoices = useWsCollection(useInvoiceStore)
  const payments = useWsCollection(usePaymentStore)
  const canCreate = usePerms().can('createRecords')
  const rows = invoices.slice().sort((a, b) => b.issueDate.localeCompare(a.issueDate))
  const outstanding = rows.reduce((n, i) => (i.voided || !i.issued ? n : n + balanceDue(i, payments)), 0)
  const overdue = rows.filter((i) => invoiceStatus(i, payments) === 'overdue').length
  return (
    <ListPage title="Invoices" icon="FileSpreadsheet" description="Create, send and track invoices. Status updates as payments come in." rows={rows}
      search={(i) => `${i.number} ${i.title ?? ''} ${i.sentTo ?? ''}`} statuses={INVOICE_STATUSES} statusOf={(i) => invoiceStatus(i, payments)}
      onOpen={(i) => openCrmDialog({ type: 'invoice', invoiceId: i.id, links: [] })} create={canCreate ? { label: 'New invoice', dialog: { type: 'invoice', links: [] } } : undefined}
      emptyText="Invoices you create from a contact, company or deal show here too."
      summary={rows.length > 0 && <p className="mb-3 text-[13px] text-muted">{formatMoney(outstanding, rows[0]?.currency)} outstanding{overdue ? ` · ${overdue} overdue` : ''}</p>}
      columns={[
        { label: 'Number', render: (i) => <span className="font-medium">{i.number}</span> },
        { label: 'Title', render: (i) => i.title || '—' },
        { label: 'Issued', render: (i) => day(i.issueDate) },
        { label: 'Due', render: (i) => day(i.dueDate) },
        { label: 'Total', align: 'right', render: (i) => formatMoney(totals(i.items).total, i.currency) },
        { label: 'Balance', align: 'right', render: (i) => (i.issued && !i.voided ? formatMoney(balanceDue(i, payments), i.currency) : '—') },
        { label: 'Linked to', render: (i) => <Stop><LinkedTo refKind="invoice" id={i.id} /></Stop> },
        { label: 'Status', render: (i) => <StatusBadge status={invoiceStatus(i, payments)} /> },
      ]} />
  )
}

export function QuotesPage() {
  const rows = useWsCollection(useQuoteStore).slice().sort((a, b) => b.issueDate.localeCompare(a.issueDate))
  const canCreate = usePerms().can('createRecords')
  return (
    <ListPage title="Quotes" icon="Receipt" description="Send quotes and convert accepted ones into invoices." rows={rows}
      search={(q) => `${q.number} ${q.title ?? ''}`} statuses={['draft', 'sent', 'accepted', 'declined', 'expired', 'converted']} statusOf={(q) => quoteStatus(q)}
      onOpen={(q) => openCrmDialog({ type: 'quote', quoteId: q.id, links: [] })} create={canCreate ? { label: 'New quote', dialog: { type: 'quote', links: [] } } : undefined}
      emptyText="Quotes you create from a contact, company or deal show here too."
      columns={[
        { label: 'Number', render: (q) => <span className="font-medium">{q.number}</span> },
        { label: 'Title', render: (q) => q.title || '—' },
        { label: 'Issued', render: (q) => day(q.issueDate) },
        { label: 'Valid until', render: (q) => day(q.validUntil) },
        { label: 'Total', align: 'right', render: (q) => formatMoney(totals(q.items).total, q.currency) },
        { label: 'Linked to', render: (q) => <Stop><LinkedTo refKind="quote" id={q.id} /></Stop> },
        { label: 'Status', render: (q) => <StatusBadge status={quoteStatus(q)} /> },
      ]} />
  )
}

export function ContractsPage() {
  const rows = useWsCollection(useContractStore).slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const canCreate = usePerms().can('createRecords')
  return (
    <ListPage title="Contracts" icon="PenLine" description="Track contract status and attach the signed files." rows={rows}
      search={(c) => `${c.title} ${c.body ?? ''}`} statuses={['draft', 'sent', 'signed', 'active', 'expired', 'terminated']} statusOf={(c) => c.status}
      onOpen={(c) => openCrmDialog({ type: 'contract', contractId: c.id, links: [] })} create={canCreate ? { label: 'New contract', dialog: { type: 'contract', links: [] } } : undefined}
      emptyText="Contracts you create from a contact, company or deal show here too."
      columns={[
        { label: 'Title', render: (c) => <span className="font-medium">{c.title}</span> },
        { label: 'Start', render: (c) => day(c.startDate) },
        { label: 'End', render: (c) => day(c.endDate) },
        { label: 'Value', align: 'right', render: (c) => (c.value !== undefined ? formatMoney(c.value, c.currency) : '—') },
        { label: 'Linked to', render: (c) => <Stop><LinkedTo refKind="contract" id={c.id} /></Stop> },
        { label: 'Status', render: (c) => <StatusBadge status={c.status} /> },
      ]} />
  )
}

type PayRow = { id: string; kind: 'link' | 'payment'; title: string; amount: number; currency: string; date: string; status: string; meta: string; refKind: string }

export function PaymentsPage() {
  const links = useWsCollection(usePaymentLinkStore)
  const payments = useWsCollection(usePaymentStore)
  const invoices = useWsCollection(useInvoiceStore)
  const canCreate = usePerms().can('createRecords')
  const invNo = new Map(invoices.map((i) => [i.id, i.number]))
  const rows: PayRow[] = [
    ...payments.map((p) => ({ id: p.id, kind: 'payment' as const, title: `${p.method}${p.invoiceId && invNo.get(p.invoiceId) ? ` · ${invNo.get(p.invoiceId)}` : ''}`, amount: p.amount, currency: p.currency, date: p.date, status: p.status, meta: [p.reference, p.source ? `via ${p.source.provider}` : ''].filter(Boolean).join(' · '), refKind: 'payment' })),
    ...links.map((l) => ({ id: l.id, kind: 'link' as const, title: l.title, amount: l.amount, currency: l.currency, date: l.createdAt, status: l.status, meta: `Payment link · ${l.provider === 'whop' ? 'Whop' : 'external'}`, refKind: 'paymentLink' })),
  ].sort((a, b) => b.date.localeCompare(a.date))
  const received = payments.filter((p) => p.status === 'succeeded')
  return (
    <ListPage title="Payments" icon="Banknote" description="Payments received and payment links sent, with their status." rows={rows}
      search={(r) => `${r.title} ${r.meta}`} statuses={['succeeded', 'pending', 'failed', 'refunded', 'active', 'paid', 'expired', 'disabled']} statusOf={(r) => r.status}
      onOpen={(r) => openCrmDialog(r.kind === 'link' ? { type: 'paymentLink', paymentLinkId: r.id, links: [] } : { type: 'payment', links: [], invoiceId: payments.find((p) => p.id === r.id)?.invoiceId })}
      create={canCreate ? { label: 'Record payment', dialog: { type: 'payment', links: [] } } : undefined}
      emptyText="Record a payment, or create a payment link from an invoice or record."
      summary={<div className="mb-3 flex flex-wrap items-center gap-2 text-[13px] text-muted">{received.length > 0 && <span>{formatMoney(received.reduce((n, p) => n + p.amount, 0), received[0]!.currency)} received</span>}{canCreate && <Button size="xs" icon="Link" onClick={() => openCrmDialog({ type: 'paymentLink', links: [] })}>New payment link</Button>}</div>}
      columns={[
        { label: 'Date', render: (r) => day(r.date) },
        { label: 'Payment', render: (r) => <span className="font-medium">{r.title}</span> },
        { label: 'Details', render: (r) => <span className="text-muted">{r.meta || '—'}</span> },
        { label: 'Amount', align: 'right', render: (r) => formatMoney(r.amount, r.currency) },
        { label: 'Linked to', render: (r) => <Stop><LinkedTo refKind={r.refKind} id={r.id} /></Stop> },
        { label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
      ]} />
  )
}
