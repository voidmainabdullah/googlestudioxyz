import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { logActivity } from '#/stores/activityStore'
import { nowIso, uid } from '#/utils/id'
import type { Contract, Invoice, LineItem, Payment, PaymentLink, Product, Quote, Ref } from '../types'
import { currentWs, makeCollection, wsItems } from '../persist'
import { associate, dropRef, linksOf } from '../relations/store'
import { formatMoney, invoiceStatus, nextNumber, totals } from './math'

export const useProductStore = makeCollection<Product>('products')
export const useInvoiceStore = makeCollection<Invoice>('invoices')
export const useQuoteStore = makeCollection<Quote>('quotes')
export const useContractStore = makeCollection<Contract>('contracts')
export const usePaymentLinkStore = makeCollection<PaymentLink>('payment-links')
export const usePaymentStore = makeCollection<Payment>('payments')

const today = () => new Date().toISOString().slice(0, 10)
const plusDays = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10)

export const newLineItem = (p?: Partial<LineItem>): LineItem => ({ id: uid('li'), description: '', quantity: 1, unitPrice: 0, taxRate: 0, discount: 0, ...p })

export function lineFromProduct(p: Product): LineItem {
  return newLineItem({ productId: p.id, description: p.name, unitPrice: p.price, taxRate: p.taxRate ?? 0 })
}

/** Writes a history line on every CRM record a billing object is linked to. */
export function logOnLinked(ref: Ref, text: string) {
  const records = useRecordStore.getState().records
  for (const l of linksOf(ref, 'record')) {
    const r = records.find((x) => x.id === l.id)
    if (r && useModuleStore.getState().modules.some((m) => m.id === r.moduleId)) logActivity({ workspaceId: r.workspaceId, action: 'billing', entity: 'record', moduleId: r.moduleId, recordId: r.id, description: text })
  }
}

function linkAll(ref: Ref, links: Ref[]) {
  for (const l of links) associate(ref, l)
}

// ---- products ----

export function saveProduct(input: Omit<Product, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'> & { id?: string }, links: Ref[] = []): Product {
  const st = useProductStore.getState()
  if (input.id && st.items.some((p) => p.id === input.id)) {
    const out = st.update(input.id, input)!
    linkAll({ kind: 'product', id: out.id }, links)
    return out
  }
  const t = nowIso()
  const p = st.add({ ...input, id: uid('prd'), workspaceId: currentWs(), createdAt: t, updatedAt: t })
  linkAll({ kind: 'product', id: p.id }, links)
  return p
}

export function deleteProduct(id: string) {
  useProductStore.getState().remove(id)
  dropRef({ kind: 'product', id })
}

// ---- invoices ----

export function nextInvoiceNumber() {
  return nextNumber('INV', wsItems(useInvoiceStore).map((i) => i.number))
}

export function blankInvoice(): Omit<Invoice, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'> {
  return { number: nextInvoiceNumber(), currency: 'USD', issueDate: today(), dueDate: plusDays(14), items: [newLineItem()], issued: false }
}

export function saveInvoice(input: Omit<Invoice, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'> & { id?: string }, links: Ref[] = []): Invoice {
  const st = useInvoiceStore.getState()
  let inv: Invoice
  if (input.id && st.items.some((i) => i.id === input.id)) inv = st.update(input.id, input)!
  else {
    const t = nowIso()
    inv = st.add({ ...input, id: uid('inv'), workspaceId: currentWs(), createdAt: t, updatedAt: t })
    linkAll({ kind: 'invoice', id: inv.id }, links)
    logOnLinked({ kind: 'invoice', id: inv.id }, `Created invoice ${inv.number} (${formatMoney(totals(inv.items).total, inv.currency)})`)
    return inv
  }
  linkAll({ kind: 'invoice', id: inv.id }, links)
  return inv
}

export function deleteInvoice(id: string) {
  useInvoiceStore.getState().remove(id)
  dropRef({ kind: 'invoice', id })
  for (const q of useQuoteStore.getState().items.filter((x) => x.invoiceId === id)) useQuoteStore.getState().update(q.id, { invoiceId: undefined })
}

export function markInvoiceSent(id: string, to: string) {
  const inv = useInvoiceStore.getState().update(id, { sentAt: nowIso(), sentTo: to, issued: true })
  if (inv) logOnLinked({ kind: 'invoice', id }, `Sent invoice ${inv.number} to ${to}`)
}

// ---- quotes ----

export function nextQuoteNumber() {
  return nextNumber('QT', wsItems(useQuoteStore).map((q) => q.number))
}

export function blankQuote(): Omit<Quote, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'> {
  return { number: nextQuoteNumber(), currency: 'USD', issueDate: today(), validUntil: plusDays(30), items: [newLineItem()], status: 'draft' }
}

export function saveQuote(input: Omit<Quote, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'> & { id?: string }, links: Ref[] = []): Quote {
  const st = useQuoteStore.getState()
  if (input.id && st.items.some((q) => q.id === input.id)) {
    const out = st.update(input.id, input)!
    linkAll({ kind: 'quote', id: out.id }, links)
    return out
  }
  const t = nowIso()
  const q = st.add({ ...input, id: uid('qt'), workspaceId: currentWs(), createdAt: t, updatedAt: t })
  linkAll({ kind: 'quote', id: q.id }, links)
  logOnLinked({ kind: 'quote', id: q.id }, `Created quote ${q.number} (${formatMoney(totals(q.items).total, q.currency)})`)
  return q
}

export function deleteQuote(id: string) {
  useQuoteStore.getState().remove(id)
  dropRef({ kind: 'quote', id })
}

/** Turns an accepted (or any not yet converted) quote into an issued invoice with the same lines and links. */
export function convertQuoteToInvoice(quoteId: string): Invoice | null {
  const q = useQuoteStore.getState().items.find((x) => x.id === quoteId)
  if (!q) return null
  if (q.invoiceId) return useInvoiceStore.getState().items.find((i) => i.id === q.invoiceId) ?? null
  const links = linksOf({ kind: 'quote', id: q.id }).filter((l) => l.kind !== 'invoice')
  const inv = saveInvoice({ number: nextInvoiceNumber(), title: q.title, currency: q.currency, issueDate: today(), dueDate: plusDays(14), items: q.items.map((li) => ({ ...li, id: uid('li') })), notes: q.notes, terms: q.terms, issued: true, quoteId: q.id }, links)
  associate({ kind: 'quote', id: q.id }, { kind: 'invoice', id: inv.id })
  useQuoteStore.getState().update(q.id, { invoiceId: inv.id, status: 'accepted' })
  logOnLinked({ kind: 'quote', id: q.id }, `Converted quote ${q.number} into invoice ${inv.number}`)
  return inv
}

// ---- contracts ----

export function saveContract(input: Omit<Contract, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'> & { id?: string }, links: Ref[] = []): Contract {
  const st = useContractStore.getState()
  const prev = input.id ? st.items.find((c) => c.id === input.id) : undefined
  if (prev) {
    const out = st.update(prev.id, input)!
    linkAll({ kind: 'contract', id: out.id }, links)
    if (prev.status !== out.status) logOnLinked({ kind: 'contract', id: out.id }, `Contract "${out.title}" is now ${out.status}`)
    return out
  }
  const t = nowIso()
  const c = st.add({ ...input, id: uid('ctr'), workspaceId: currentWs(), createdAt: t, updatedAt: t })
  linkAll({ kind: 'contract', id: c.id }, links)
  logOnLinked({ kind: 'contract', id: c.id }, `Created contract "${c.title}"`)
  return c
}

export function deleteContract(id: string) {
  useContractStore.getState().remove(id)
  dropRef({ kind: 'contract', id })
}

// ---- payment links ----

export function savePaymentLink(input: Omit<PaymentLink, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'> & { id?: string }, links: Ref[] = []): PaymentLink {
  const st = usePaymentLinkStore.getState()
  if (input.id && st.items.some((p) => p.id === input.id)) {
    const out = st.update(input.id, input)!
    linkAll({ kind: 'paymentLink', id: out.id }, links)
    return out
  }
  const t = nowIso()
  const pl = st.add({ ...input, id: input.id ?? uid('pl'), workspaceId: currentWs(), createdAt: t, updatedAt: t })
  const all = [...links]
  if (pl.invoiceId) {
    all.push({ kind: 'invoice', id: pl.invoiceId }, ...linksOf({ kind: 'invoice', id: pl.invoiceId }, 'record'))
  }
  linkAll({ kind: 'paymentLink', id: pl.id }, all)
  logOnLinked({ kind: 'paymentLink', id: pl.id }, `Created payment link "${pl.title}" (${formatMoney(pl.amount, pl.currency)})`)
  return pl
}

export function deletePaymentLink(id: string) {
  usePaymentLinkStore.getState().remove(id)
  dropRef({ kind: 'paymentLink', id })
}

// ---- payments ----

export type PaymentInput = Omit<Payment, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'>

/**
 * Records a payment. The invoice's status is derived from its payments, so it follows at once; when the invoice becomes paid its
 * payment links are closed and every linked record gets a history line.
 */
export function recordPayment(input: PaymentInput, links: Ref[] = []): Payment | null {
  const st = usePaymentStore.getState()
  if (input.source && wsItems(usePaymentStore).some((p) => p.source?.provider === input.source!.provider && p.source.eventId === input.source!.eventId)) return null
  const invBefore = input.invoiceId ? useInvoiceStore.getState().items.find((i) => i.id === input.invoiceId) : undefined
  const before = invBefore ? invoiceStatus(invBefore, st.items) : undefined
  const t = nowIso()
  const p = st.add({ ...input, id: uid('pay'), workspaceId: currentWs(), createdAt: t, updatedAt: t })
  const ref: Ref = { kind: 'payment', id: p.id }
  const all = [...links]
  if (p.invoiceId) all.push({ kind: 'invoice', id: p.invoiceId }, ...linksOf({ kind: 'invoice', id: p.invoiceId }, 'record'))
  if (p.paymentLinkId) all.push({ kind: 'paymentLink', id: p.paymentLinkId }, ...linksOf({ kind: 'paymentLink', id: p.paymentLinkId }, 'record'))
  linkAll(ref, all)
  logOnLinked(ref, `Payment ${p.status}: ${formatMoney(p.amount, p.currency)}${p.method ? ` by ${p.method}` : ''}`)
  afterPaymentChange(p.invoiceId, before, p.paymentLinkId)
  return p
}

export function updatePayment(id: string, patch: Partial<PaymentInput>) {
  const prev = usePaymentStore.getState().items.find((p) => p.id === id)
  const inv = prev?.invoiceId ? useInvoiceStore.getState().items.find((i) => i.id === prev.invoiceId) : undefined
  const before = inv ? invoiceStatus(inv, usePaymentStore.getState().items) : undefined
  const out = usePaymentStore.getState().update(id, patch)
  if (out) afterPaymentChange(out.invoiceId, before, out.paymentLinkId)
  return out
}

export function deletePayment(id: string) {
  const prev = usePaymentStore.getState().items.find((p) => p.id === id)
  const inv = prev?.invoiceId ? useInvoiceStore.getState().items.find((i) => i.id === prev.invoiceId) : undefined
  const before = inv ? invoiceStatus(inv, usePaymentStore.getState().items) : undefined
  usePaymentStore.getState().remove(id)
  dropRef({ kind: 'payment', id })
  afterPaymentChange(prev?.invoiceId, before)
}

function afterPaymentChange(invoiceId: string | undefined, before: string | undefined, linkId?: string) {
  const payments = usePaymentStore.getState().items
  if (linkId) {
    const pl = usePaymentLinkStore.getState().items.find((x) => x.id === linkId)
    const paid = payments.filter((p) => p.paymentLinkId === linkId && p.status === 'succeeded').reduce((s, p) => s + p.amount, 0)
    if (pl && pl.status === 'active' && paid >= pl.amount - 0.004) usePaymentLinkStore.getState().update(linkId, { status: 'paid' })
  }
  if (!invoiceId) return
  const inv = useInvoiceStore.getState().items.find((i) => i.id === invoiceId)
  if (!inv) return
  if (!inv.issued) useInvoiceStore.getState().update(inv.id, { issued: true })
  const after = invoiceStatus({ ...inv, issued: true }, payments)
  if (after !== before) {
    logOnLinked({ kind: 'invoice', id: inv.id }, `Invoice ${inv.number} is now ${after}`)
    if (after === 'paid') for (const pl of usePaymentLinkStore.getState().items.filter((x) => x.invoiceId === inv.id && x.status === 'active')) usePaymentLinkStore.getState().update(pl.id, { status: 'paid' })
  }
}
