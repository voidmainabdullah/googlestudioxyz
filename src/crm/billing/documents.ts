import { format } from 'date-fns'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useSettingsStore } from '#/stores/settingsStore'
import { recordTitle } from '#/utils/records'
import type { Contract, Invoice, LineItem, Quote, Ref } from '../types'
import { linksOf } from '../relations/store'
import { roleOfModule } from '../relations/roles'
import { contactChannels } from '../actions/channels'
import { saveDocument } from '../documents/store'
import { formatMoney, lineNet, paidAmount, totals } from './math'
import { PdfFlow, buildPdf } from './pdf'
import { usePaymentStore } from './store'

const fmt = (d?: string) => (d ? format(new Date(`${d.slice(0, 10)}T00:00:00`), 'MMM d, yyyy') : '—')
const GREY: [number, number, number] = [0.45, 0.45, 0.5]

/** "Bill to" lines: the linked company first, then the contact, with email / phone when known. */
export function billToLines(ref: Ref): string[] {
  const records = useRecordStore.getState().records
  const modules = useModuleStore.getState().modules
  const linked = linksOf(ref, 'record').map((l) => records.find((r) => r.id === l.id)).filter((r): r is NonNullable<typeof r> => !!r && !r.deletedAt)
  const withRole = linked.map((r) => ({ r, m: modules.find((m) => m.id === r.moduleId)! })).filter((x) => x.m).map((x) => ({ ...x, role: roleOfModule(x.m) }))
  const order = ['company', 'contact', 'deal', 'none']
  withRole.sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role))
  const out: string[] = []
  for (const x of withRole.filter((w) => w.role === 'company' || w.role === 'contact').slice(0, 2)) {
    out.push(recordTitle(x.m, x.r))
    const ch = contactChannels(x.m, x.r)
    if (ch.email) out.push(ch.email)
    if (ch.phone) out.push(ch.phone)
  }
  return out
}

function itemsTable(flow: PdfFlow, items: LineItem[], currency: string) {
  const cols = { item: flow.left, qty: 330, price: 410, amount: flow.right }
  flow.push({ type: 'rect', x: flow.left - 4, y: flow.y - 20, w: flow.right - flow.left + 8, h: 18, fill: [0.95, 0.95, 0.96] })
  flow.row([{ x: cols.item, text: 'Item', bold: true }, { x: cols.qty, text: 'Qty', bold: true }, { x: cols.price, text: 'Unit price', bold: true }, { x: cols.amount, text: 'Amount', bold: true, align: 'right' }], 9)
  flow.gap(4)
  for (const li of items) {
    const extra = [li.discount ? `${li.discount}% off` : '', li.taxRate ? `${li.taxRate}% tax` : ''].filter(Boolean).join(', ')
    flow.row([{ x: cols.item, text: (li.description || 'Item').slice(0, 52) }, { x: cols.qty, text: String(li.quantity) }, { x: cols.price, text: formatMoney(li.unitPrice, currency) }, { x: cols.amount, text: formatMoney(lineNet(li), currency), align: 'right' }], 10)
    if (extra) flow.row([{ x: cols.item, text: extra }], 8, GREY)
  }
  flow.rule()
  const t = totals(items)
  const sum = (label: string, value: string, bold = false) => flow.row([{ x: 380, text: label, bold }, { x: flow.right, text: value, align: 'right', bold }], bold ? 11 : 10)
  sum('Subtotal', formatMoney(t.subtotal, currency))
  if (t.discount) sum('Discount', `-${formatMoney(t.discount, currency)}`)
  sum('Tax', formatMoney(t.tax, currency))
  sum('Total', formatMoney(t.total, currency), true)
  return t
}

function header(flow: PdfFlow, title: string, number: string, meta: [string, string][], billTo: string[]) {
  const brand = useSettingsStore.getState().settings.brand.brandName || 'Zedue'
  flow.row([{ x: flow.left, text: brand, bold: true }, { x: flow.right, text: title.toUpperCase(), bold: true, align: 'right' }], 18)
  flow.row([{ x: flow.right, text: number, align: 'right' }], 10, GREY)
  flow.gap(14)
  const startY = flow.y
  flow.text('Bill to', { size: 9, bold: true, color: GREY })
  for (const l of billTo.length ? billTo : ['—']) flow.text(l, { size: 10 })
  const endY = flow.y
  flow.y = startY
  for (const [k, v] of meta) flow.row([{ x: 360, text: k, bold: true }, { x: flow.right, text: v, align: 'right' }], 9)
  flow.y = Math.min(endY, flow.y)
  flow.gap(18)
}

export function invoicePdf(inv: Invoice): Uint8Array {
  const flow = new PdfFlow()
  const payments = usePaymentStore.getState().items
  header(flow, 'Invoice', inv.number, [['Issue date', fmt(inv.issueDate)], ['Due date', fmt(inv.dueDate)], ['Currency', inv.currency]], billToLines({ kind: 'invoice', id: inv.id }))
  if (inv.title) flow.text(inv.title, { size: 12, bold: true })
  flow.gap(6)
  const t = itemsTable(flow, inv.items, inv.currency)
  const paid = paidAmount(inv.id, payments)
  if (paid > 0) {
    flow.row([{ x: 380, text: 'Paid' }, { x: flow.right, text: `-${formatMoney(paid, inv.currency)}`, align: 'right' }], 10)
    flow.row([{ x: 380, text: 'Balance due', bold: true }, { x: flow.right, text: formatMoney(Math.max(0, t.total - paid), inv.currency), align: 'right', bold: true }], 11)
  }
  if (inv.notes) { flow.gap(16); flow.text('Notes', { size: 9, bold: true, color: GREY }); flow.text(inv.notes, { size: 10 }) }
  if (inv.terms) { flow.gap(10); flow.text('Terms', { size: 9, bold: true, color: GREY }); flow.text(inv.terms, { size: 10 }) }
  return buildPdf(flow.pages, `Invoice ${inv.number}`)
}

export function quotePdf(q: Quote): Uint8Array {
  const flow = new PdfFlow()
  header(flow, 'Quote', q.number, [['Issue date', fmt(q.issueDate)], ['Valid until', fmt(q.validUntil)], ['Currency', q.currency]], billToLines({ kind: 'quote', id: q.id }))
  if (q.title) flow.text(q.title, { size: 12, bold: true })
  flow.gap(6)
  itemsTable(flow, q.items, q.currency)
  if (q.notes) { flow.gap(16); flow.text('Notes', { size: 9, bold: true, color: GREY }); flow.text(q.notes, { size: 10 }) }
  if (q.terms) { flow.gap(10); flow.text('Terms', { size: 9, bold: true, color: GREY }); flow.text(q.terms, { size: 10 }) }
  return buildPdf(flow.pages, `Quote ${q.number}`)
}

export function contractPdf(c: Contract): Uint8Array {
  const flow = new PdfFlow()
  header(flow, 'Contract', c.title, [['Status', c.status], ['Start', fmt(c.startDate)], ['End', fmt(c.endDate)], ...(c.value ? [['Value', formatMoney(c.value, c.currency)] as [string, string]] : [])], billToLines({ kind: 'contract', id: c.id }))
  flow.text(c.title, { size: 14, bold: true })
  flow.gap(8)
  flow.text(c.body || 'No contract text has been written yet.', { size: 10.5 })
  flow.gap(40)
  flow.row([{ x: flow.left, text: '______________________________' }, { x: 330, text: '______________________________' }], 10)
  flow.row([{ x: flow.left, text: 'Signature (provider)' }, { x: 330, text: 'Signature (client)' }], 9, GREY)
  return buildPdf(flow.pages, c.title)
}

/** Builds the PDF and files it in Documents, linked to the billing object and every record it is linked to. */
export async function fileBillingPdf(kind: 'invoice' | 'quote' | 'contract', obj: Invoice | Quote | Contract) {
  const bytes = kind === 'invoice' ? invoicePdf(obj as Invoice) : kind === 'quote' ? quotePdf(obj as Quote) : contractPdf(obj as Contract)
  const name = kind === 'contract' ? `${(obj as Contract).title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Contract'}.pdf` : `${kind === 'invoice' ? 'Invoice' : 'Quote'} ${(obj as Invoice).number}.pdf`
  const ref: Ref = { kind, id: obj.id }
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' })
  return saveDocument(blob, { name, mime: 'application/pdf', category: kind, links: [ref, ...linksOf(ref, 'record')] })
}

export function downloadBytes(bytes: Uint8Array, name: string, mime = 'application/pdf') {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
