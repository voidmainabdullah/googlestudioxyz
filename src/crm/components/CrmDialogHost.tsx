import { useEffect } from 'react'
import { useAuthStore } from '#/genius/auth/authStore'
import { toast } from '#/utils/toast'
import type { ModuleRole } from '../types'
import { useCrmDialogs, type CrmDialog } from '../actions/dialogs'
import { linkRecords } from '../relations/store'
import { syncProviderPayments } from '../billing/sync'
import { bridgeRecordActions } from '../actions/bridge'
import { useRecord, useRecordLinks } from './hooks'
import { EngagementDialog } from './EngagementDialog'
import { TaskDialog } from './TaskDialog'
import { LinkPicker } from './LinkPicker'
import { InvoiceEditor } from './billing/InvoiceEditor'
import { QuoteEditor } from './billing/QuoteEditor'
import { ContractEditor } from './billing/ContractEditor'
import { PaymentLinkEditor } from './billing/PaymentLinkEditor'
import { PaymentDialog } from './billing/PaymentDialog'
import { ProductDialog } from './billing/ProductDialog'
import { SendInvoiceDialog } from './billing/SendInvoiceDialog'
import { DocumentUploadDialog } from './documents/DocumentUploadDialog'
import { DocumentViewer } from './documents/DocumentViewer'

function LinkRecordDialog({ recordId, roles, title, onClose }: { recordId: string; roles?: ModuleRole[]; title?: string; onClose: () => void }) {
  const record = useRecord(recordId)
  const links = useRecordLinks(record)
  return (
    <LinkPicker
      open
      onClose={onClose}
      roles={roles}
      title={title}
      excludeIds={[recordId, ...links.map((l) => l.record.id)]}
      onPick={(id) => {
        const res = linkRecords(recordId, id)
        if (!res.ok) toast.error('Could not link', res.message)
      }}
    />
  )
}

function DialogView({ dialog: d, onClose }: { dialog: CrmDialog; onClose: () => void }) {
  switch (d.type) {
    case 'engagement': return <EngagementDialog kind={d.kind} links={d.links} scheduled={d.scheduled} engagementId={d.engagementId} onClose={onClose} />
    case 'task': return <TaskDialog links={d.links} onClose={onClose} />
    case 'invoice': return <InvoiceEditor invoiceId={d.invoiceId} links={d.links} onClose={onClose} />
    case 'quote': return <QuoteEditor quoteId={d.quoteId} links={d.links} onClose={onClose} />
    case 'contract': return <ContractEditor contractId={d.contractId} links={d.links} onClose={onClose} />
    case 'paymentLink': return <PaymentLinkEditor paymentLinkId={d.paymentLinkId} invoiceId={d.invoiceId} links={d.links} onClose={onClose} />
    case 'payment': return <PaymentDialog invoiceId={d.invoiceId} paymentLinkId={d.paymentLinkId} links={d.links} onClose={onClose} />
    case 'product': return <ProductDialog productId={d.productId} links={d.links} onClose={onClose} />
    case 'document': return <DocumentUploadDialog links={d.links} category={d.category} folderId={d.folderId} onClose={onClose} />
    case 'linkRecord': return <LinkRecordDialog recordId={d.recordId} roles={d.roles} title={d.title} onClose={onClose} />
    case 'sendInvoice': return <SendInvoiceDialog invoiceId={d.invoiceId} onClose={onClose} />
    case 'viewDocument': return <DocumentViewer documentId={d.documentId} onClose={onClose} />
  }
}

/** Pulls verified provider payments (Whop webhook events) into the local payment records once per sign-in, then every few minutes. */
function useProviderSync() {
  const auth = useAuthStore((s) => s.status)
  useEffect(() => {
    if (auth !== 'signedIn') return
    const run = () => void syncProviderPayments().then((r) => { if (r.applied) toast.success(`${r.applied} payment${r.applied === 1 ? '' : 's'} received`, 'Invoices were updated from your payment provider.') }).catch(() => undefined)
    run()
    const t = window.setInterval(run, 5 * 60_000)
    return () => window.clearInterval(t)
  }, [auth])
}

/** Draws the open CRM dialogs (quick actions, editors, viewers). Mounted once in the app shell. */
export function CrmDialogHost() {
  const stack = useCrmDialogs((s) => s.stack)
  const close = useCrmDialogs((s) => s.close)
  useProviderSync()
  useEffect(() => bridgeRecordActions(), [])
  return (
    <>
      {stack.map(({ key, dialog }) => <DialogView key={key} dialog={dialog} onClose={() => close(key)} />)}
    </>
  )
}
