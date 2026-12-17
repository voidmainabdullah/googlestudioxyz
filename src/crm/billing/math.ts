import type { Invoice, InvoiceStatus, LineItem, Payment, Quote, QuoteStatus } from '../types'

/** Billing arithmetic. Pure: every status shown in the app is derived here from items, payments and dates. */
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100

export function lineNet(li: Pick<LineItem, 'quantity' | 'unitPrice' | 'discount'>): number {
  const gross = (Number(li.quantity) || 0) * (Number(li.unitPrice) || 0)
  return round2(gross * (1 - Math.min(100, Math.max(0, Number(li.discount) || 0)) / 100))
}

export interface Totals {
  subtotal: number
  discount: number
  tax: number
  total: number
}

export function totals(items: LineItem[]): Totals {
  let gross = 0
  let net = 0
  let tax = 0
  for (const li of items) {
    const g = round2((Number(li.quantity) || 0) * (Number(li.unitPrice) || 0))
    const n = lineNet(li)
    gross += g
    net += n
    tax += round2(n * (Number(li.taxRate) || 0) / 100)
  }
  return { subtotal: round2(gross), discount: round2(gross - net), tax: round2(tax), total: round2(net + tax) }
}

const forInvoice = (payments: Payment[], invoiceId: string) => payments.filter((p) => p.invoiceId === invoiceId)

/** Money received for an invoice: succeeded payments only (refunded ones gave it back). */
export function paidAmount(invoiceId: string, payments: Payment[]): number {
  return round2(forInvoice(payments, invoiceId).filter((p) => p.status === 'succeeded').reduce((s, p) => s + p.amount, 0))
}

export function pendingAmount(invoiceId: string, payments: Payment[]): number {
  return round2(forInvoice(payments, invoiceId).filter((p) => p.status === 'pending').reduce((s, p) => s + p.amount, 0))
}

export function balanceDue(inv: Invoice, payments: Payment[]): number {
  return Math.max(0, round2(totals(inv.items).total - paidAmount(inv.id, payments)))
}

const dayOf = (d: Date | string) => (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10))

/**
 * Paid: fully paid. Pending: a payment is in progress or only part has been paid. Overdue: unpaid after the due date.
 * Unpaid: issued and nothing received yet. Draft / void are set by the user.
 */
export function invoiceStatus(inv: Invoice, payments: Payment[], today: Date | string = new Date()): InvoiceStatus {
  if (inv.voided) return 'void'
  if (!inv.issued) return 'draft'
  const total = totals(inv.items).total
  const paid = paidAmount(inv.id, payments)
  if (total > 0 ? paid >= total - 0.004 : paid > 0 || forInvoice(payments, inv.id).length > 0) return 'paid'
  if (pendingAmount(inv.id, payments) > 0 || paid > 0) return 'pending'
  if (inv.dueDate && dayOf(inv.dueDate) < dayOf(today)) return 'overdue'
  return 'unpaid'
}

export function quoteStatus(q: Quote, today: Date | string = new Date()): QuoteStatus {
  if (q.invoiceId) return 'converted'
  if ((q.status === 'draft' || q.status === 'sent') && q.validUntil && dayOf(q.validUntil) < dayOf(today)) return 'expired'
  return q.status
}

/** The next number in a series: INV-0001, INV-0002… (ignores numbers that do not follow the pattern). */
export function nextNumber(prefix: string, existing: string[]): string {
  let max = 0
  const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)$`)
  for (const n of existing) {
    const m = re.exec(n)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `${prefix}-${String(max + 1).padStart(4, '0')}`
}

export function formatMoney(amount: number, currency = 'USD'): string {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount || 0)
  } catch {
    return `${currency} ${(amount || 0).toFixed(2)}`
  }
}

export const STATUS_COLOR: Record<string, string> = {
  draft: '#9aa0a6',
  unpaid: '#f59e0b',
  pending: '#3b82f6',
  paid: '#22c55e',
  overdue: '#ef4444',
  void: '#64748b',
  sent: '#3b82f6',
  accepted: '#22c55e',
  declined: '#ef4444',
  expired: '#64748b',
  converted: '#8b5cf6',
  signed: '#22c55e',
  active: '#22c55e',
  terminated: '#ef4444',
  succeeded: '#22c55e',
  failed: '#ef4444',
  refunded: '#64748b',
  disabled: '#64748b',
}

export const statusLabel = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
