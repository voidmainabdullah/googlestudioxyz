import { create } from 'zustand'
import type { EngagementKind, ModuleRole, Ref } from '../types'

/** One open CRM dialog at a time, opened from anywhere (quick actions, other menus) and drawn by <CrmDialogHost />. */
export type CrmDialog =
  | { type: 'engagement'; kind: EngagementKind; links: Ref[]; scheduled?: boolean; engagementId?: string }
  | { type: 'task'; links: Ref[] }
  | { type: 'invoice'; links: Ref[]; invoiceId?: string }
  | { type: 'quote'; links: Ref[]; quoteId?: string }
  | { type: 'contract'; links: Ref[]; contractId?: string }
  | { type: 'paymentLink'; links: Ref[]; invoiceId?: string; paymentLinkId?: string }
  | { type: 'payment'; links: Ref[]; invoiceId?: string; paymentLinkId?: string }
  | { type: 'product'; links: Ref[]; productId?: string }
  | { type: 'document'; links: Ref[]; category?: string; folderId?: string }
  | { type: 'linkRecord'; recordId: string; moduleId?: string; roles?: ModuleRole[]; title?: string }
  | { type: 'sendInvoice'; invoiceId: string }
  | { type: 'viewDocument'; documentId: string }

interface DialogState {
  /** open dialogs, oldest first: a dialog opened from another one (a payment from an invoice) sits on top and closes back to it */
  stack: { key: number; dialog: CrmDialog }[]
  open: (d: CrmDialog) => void
  close: (key?: number) => void
}

let seq = 0
export const useCrmDialogs = create<DialogState>((set) => ({
  stack: [],
  open: (dialog) => set((s) => ({ stack: [...s.stack, { key: ++seq, dialog }] })),
  close: (key) => set((s) => ({ stack: key === undefined ? s.stack.slice(0, -1) : s.stack.filter((d) => d.key !== key) })),
}))

export const openCrmDialog = (d: CrmDialog) => useCrmDialogs.getState().open(d)
