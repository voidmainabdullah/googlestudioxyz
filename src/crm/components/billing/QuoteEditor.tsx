import { useEffect, useState } from 'react'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Field, Input, Select, Textarea } from '#/components/ui/controls'
import { DatePicker } from '#/components/ui/DatePicker'
import { Menu } from '#/components/ui/Popover'
import { Notice } from '#/components/ui/misc'
import { confirmDialog, toast } from '#/utils/toast'
import type { Quote, Ref } from '../../types'
import { formatMoney, quoteStatus, totals } from '../../billing/math'
import { blankQuote, convertQuoteToInvoice, deleteQuote, saveQuote, useQuoteStore } from '../../billing/store'
import { downloadBytes, fileBillingPdf, quotePdf } from '../../billing/documents'
import { syncLinks } from '../../relations/store'
import { openCrmDialog } from '../../actions/dialogs'
import { useRefsOf } from '../hooks'
import { LinksField } from '../LinksField'
import { CURRENCIES, LineItemsEditor } from './LineItemsEditor'
import { StatusBadge } from './StatusBadge'

type Draft = Omit<Quote, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'> & { id?: string }

export function QuoteEditor({ quoteId, links: initialLinks, onClose }: { quoteId?: string; links: Ref[]; onClose: () => void }) {
  const existing = useQuoteStore((s) => s.items.find((q) => q.id === quoteId))
  const savedLinks = useRefsOf(quoteId ? { kind: 'quote', id: quoteId } : null, 'record')
  const [draft, setDraft] = useState<Draft>(() => (existing ? { ...existing } : blankQuote()))
  const [links, setLinks] = useState<Ref[]>(initialLinks)
  useEffect(() => { if (quoteId) setLinks(savedLinks) }, [quoteId, savedLinks.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }))
  const status = existing ? quoteStatus(existing) : 'draft'
  const converted = status === 'converted'

  const persist = (patch: Partial<Draft> = {}): Quote | null => {
    if (!draft.items.some((li) => li.description.trim() || li.unitPrice)) { toast.warning('Add at least one line item'); return null }
    const q = saveQuote({ ...draft, ...patch }, existing ? [] : links)
    if (existing) syncLinks({ kind: 'quote', id: q.id }, links)
    setDraft({ ...q })
    return q
  }
  const save = () => {
    const q = persist()
    if (q) { toast.success(existing ? 'Quote saved' : 'Quote created', q.number); onClose() }
  }
  const convert = () => {
    const q = existing && converted ? existing : persist()
    if (!q) return
    const inv = convertQuoteToInvoice(q.id)
    if (inv) {
      toast.success('Converted to invoice', inv.number)
      onClose()
      openCrmDialog({ type: 'invoice', links: [], invoiceId: inv.id })
    }
  }

  return (
    <Modal open onClose={onClose} size="xl" title={existing ? `Quote ${existing.number}` : 'New quote'} description={existing ? formatMoney(totals(existing.items).total, existing.currency) : 'Prices for the customer to accept; convert it to an invoice in one click.'}
      footer={
        <>
          {existing && (
            <Menu align="left" width={230}
              items={[
                { label: 'Mark as sent', icon: 'Send', disabled: converted, onClick: () => persist({ status: 'sent', sentAt: new Date().toISOString() }) },
                { label: 'Mark as accepted', icon: 'CircleCheck', disabled: converted, onClick: () => persist({ status: 'accepted' }) },
                { label: 'Mark as declined', icon: 'Ban', disabled: converted, onClick: () => persist({ status: 'declined' }) },
                { divider: true },
                { label: 'Download PDF', icon: 'Download', onClick: () => { const q = persist(); if (q) downloadBytes(quotePdf(q), `Quote ${q.number}.pdf`) } },
                { label: 'Save PDF to documents', icon: 'FileDown', onClick: () => { const q = persist(); if (q) void fileBillingPdf('quote', q).then((d) => d && toast.success('Saved to documents', d.name)) } },
                { divider: true },
                { label: 'Delete quote', icon: 'Trash2', danger: true, onClick: async () => {
                  if (!(await confirmDialog({ title: `Delete quote ${existing.number}?`, message: 'This cannot be undone.', confirmLabel: 'Delete', danger: true }))) return
                  deleteQuote(existing.id)
                  onClose()
                } },
              ]}
              trigger={({ toggle, ref }) => <Button ref={ref} onClick={toggle} icon="MoreHorizontal" className="mr-auto">More</Button>}
            />
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button icon="FileSpreadsheet" onClick={convert}>{converted ? 'Open invoice' : 'Convert to invoice'}</Button>
          <Button variant="primary" onClick={save} disabled={converted}>Save</Button>
        </>
      }>
      <div className="space-y-4">
        {existing && <StatusBadge status={status} />}
        {converted && <Notice tone="info">This quote was converted into an invoice; edit the invoice instead.</Notice>}
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Number"><Input value={draft.number} disabled={converted} onChange={(e) => set({ number: e.target.value })} /></Field>
          <Field label="Currency"><Select value={draft.currency} disabled={converted} onChange={(e) => set({ currency: e.target.value })} searchable>{CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</Select></Field>
          <Field label="Issue date"><DatePicker value={draft.issueDate} disabled={converted} onChange={(v) => set({ issueDate: v })} clearable={false} aria-label="Issue date" /></Field>
          <Field label="Valid until"><DatePicker value={draft.validUntil} disabled={converted} onChange={(v) => set({ validUntil: v })} clearable={false} aria-label="Valid until" /></Field>
        </div>
        <Field label="Title"><Input value={draft.title ?? ''} disabled={converted} onChange={(e) => set({ title: e.target.value })} placeholder="e.g. Annual support plan" /></Field>
        <LineItemsEditor items={draft.items} currency={draft.currency} disabled={converted} onChange={(items) => set({ items })} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Notes"><Textarea value={draft.notes ?? ''} disabled={converted} onChange={(e) => set({ notes: e.target.value })} rows={3} /></Field>
          <Field label="Terms"><Textarea value={draft.terms ?? ''} disabled={converted} onChange={(e) => set({ terms: e.target.value })} rows={3} /></Field>
        </div>
        <LinksField value={links} onChange={setLinks} />
      </div>
    </Modal>
  )
}
