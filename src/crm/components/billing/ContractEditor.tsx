import { useEffect, useState } from 'react'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Field, Input, NumberInput, Select, Textarea } from '#/components/ui/controls'
import { DatePicker } from '#/components/ui/DatePicker'
import { Menu } from '#/components/ui/Popover'
import { confirmDialog, toast } from '#/utils/toast'
import type { Contract, ContractStatus, Ref } from '../../types'
import { deleteContract, saveContract, useContractStore } from '../../billing/store'
import { contractPdf, downloadBytes, fileBillingPdf } from '../../billing/documents'
import { syncLinks } from '../../relations/store'
import { useRefsOf } from '../hooks'
import { LinksField } from '../LinksField'
import { LinkedDocs } from '../documents/LinkedDocs'
import { CURRENCIES } from './LineItemsEditor'

type Draft = Omit<Contract, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'> & { id?: string }
export const CONTRACT_STATUSES: ContractStatus[] = ['draft', 'sent', 'signed', 'active', 'expired', 'terminated']

export function ContractEditor({ contractId, links: initialLinks, onClose }: { contractId?: string; links: Ref[]; onClose: () => void }) {
  const existing = useContractStore((s) => s.items.find((c) => c.id === contractId))
  const savedLinks = useRefsOf(contractId ? { kind: 'contract', id: contractId } : null, 'record')
  const [draft, setDraft] = useState<Draft>(() => existing ? { ...existing } : { title: '', status: 'draft', currency: 'USD', startDate: new Date().toISOString().slice(0, 10) })
  const [links, setLinks] = useState<Ref[]>(initialLinks)
  const [savedId, setSavedId] = useState(contractId)
  useEffect(() => { if (contractId) setLinks(savedLinks) }, [contractId, savedLinks.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }))

  const persist = (): Contract | null => {
    if (!draft.title.trim()) { toast.warning('Give the contract a title'); return null }
    const signedAt = draft.status === 'signed' && !draft.signedAt ? new Date().toISOString().slice(0, 10) : draft.signedAt
    const isNew = !savedId
    const c = saveContract({ ...draft, id: savedId, signedAt }, isNew ? links : [])
    if (!isNew) syncLinks({ kind: 'contract', id: c.id }, links)
    setDraft({ ...c })
    setSavedId(c.id)
    return c
  }

  return (
    <Modal open onClose={onClose} size="lg" title={existing ? existing.title : 'New contract'} description="Status, dates, value, the agreement text and signed copies."
      footer={
        <>
          {savedId && (
            <Menu align="left" width={230}
              items={[
                { label: 'Download PDF', icon: 'Download', onClick: () => { const c = persist(); if (c) downloadBytes(contractPdf(c), `${c.title}.pdf`) } },
                { label: 'Save PDF to documents', icon: 'FileDown', onClick: () => { const c = persist(); if (c) void fileBillingPdf('contract', c).then((d) => d && toast.success('Saved to documents', d.name)) } },
                { divider: true },
                { label: 'Delete contract', icon: 'Trash2', danger: true, onClick: async () => {
                  if (!(await confirmDialog({ title: 'Delete this contract?', message: 'Its documents stay in Documents.', confirmLabel: 'Delete', danger: true }))) return
                  deleteContract(savedId)
                  onClose()
                } },
              ]}
              trigger={({ toggle, ref }) => <Button ref={ref} onClick={toggle} icon="MoreHorizontal" className="mr-auto">More</Button>}
            />
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => { const c = persist(); if (c) { toast.success('Contract saved'); onClose() } }}>Save</Button>
        </>
      }>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Title" required className="sm:col-span-2"><Input data-autofocus value={draft.title} onChange={(e) => set({ title: e.target.value })} placeholder="Master services agreement" /></Field>
          <Field label="Status"><Select value={draft.status} onChange={(e) => set({ status: e.target.value as ContractStatus })}>{CONTRACT_STATUSES.map((s) => <option key={s} value={s}>{s[0]!.toUpperCase() + s.slice(1)}</option>)}</Select></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Value"><NumberInput value={draft.value ?? ''} min={0} onChange={(v) => set({ value: v === '' ? undefined : v })} /></Field>
          <Field label="Currency"><Select value={draft.currency} onChange={(e) => set({ currency: e.target.value })} searchable>{CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</Select></Field>
          <Field label="Start"><DatePicker value={draft.startDate ?? ''} onChange={(v) => set({ startDate: v || undefined })} aria-label="Start date" /></Field>
          <Field label="End"><DatePicker value={draft.endDate ?? ''} onChange={(v) => set({ endDate: v || undefined })} aria-label="End date" /></Field>
        </div>
        {(draft.status === 'signed' || draft.signedAt) && <Field label="Signed on" className="max-w-xs"><DatePicker value={draft.signedAt ?? ''} onChange={(v) => set({ signedAt: v || undefined })} aria-label="Signed on" /></Field>}
        <Field label="Agreement text"><Textarea value={draft.body ?? ''} onChange={(e) => set({ body: e.target.value })} rows={6} placeholder="Scope, payment terms, duration…" /></Field>
        <LinksField value={links} onChange={setLinks} />
        <div>
          <div className="mb-1.5 text-[13px] font-medium">Attached documents</div>
          {savedId ? (
            <LinkedDocs refs={[{ kind: 'contract', id: savedId }]} uploadLinks={[{ kind: 'contract', id: savedId }, ...links]} category="contract" emptyText="Attach the signed copy or drafts." />
          ) : (
            <Button size="sm" icon="Paperclip" onClick={() => persist()}>Save to attach files</Button>
          )}
        </div>
      </div>
    </Modal>
  )
}
