import type { ID } from '#/types'

/**
 * A pointer to anything the relationship engine can connect: a CRM record (`kind: 'record'`), a billing object, a document,
 * an engagement, or an object owned by another part of the app (tickets, meetings…) under its own kind.
 */
export interface Ref {
  kind: RefKind
  id: ID
}
export type RefKind = 'record' | 'product' | 'invoice' | 'quote' | 'contract' | 'paymentLink' | 'payment' | 'document' | 'engagement' | (string & {})

/** An undirected many-to-many link between two refs. */
export interface Association {
  id: ID
  workspaceId: ID
  a: Ref
  b: Ref
  label?: string
  createdAt: string
  createdBy?: ID
}

/** What a module stands for in the relationship engine. */
export type ModuleRole = 'contact' | 'company' | 'deal' | 'none'

/** Logged or scheduled communication on one or more records. */
export type EngagementKind = 'note' | 'email' | 'call' | 'meeting' | 'whatsapp' | 'sms' | 'linkedin' | 'postal'

export interface Engagement {
  id: ID
  workspaceId: ID
  kind: EngagementKind
  subject: string
  body?: string
  /** when it happened (logged) or is planned (scheduled meeting) */
  at: string
  durationMin?: number
  direction?: 'inbound' | 'outbound'
  outcome?: string
  /** a scheduled meeting / call that has not happened yet */
  scheduled?: boolean
  createdAt: string
  updatedAt: string
  createdBy?: ID
}

// ---- billing ---------------------------------------------------------------------------------------------------------

export interface Product {
  id: ID
  workspaceId: ID
  name: string
  description?: string
  price: number
  currency: string
  sku?: string
  /** billing unit, e.g. "hour", "seat" */
  unit?: string
  taxRate?: number
  active: boolean
  createdAt: string
  updatedAt: string
}

export interface LineItem {
  id: ID
  productId?: ID
  description: string
  quantity: number
  unitPrice: number
  /** percent */
  taxRate: number
  /** percent */
  discount: number
}

/** Paid / Unpaid / Pending / Overdue are derived from payments and dates; draft and void are explicit. */
export type InvoiceStatus = 'draft' | 'unpaid' | 'pending' | 'paid' | 'overdue' | 'void'

export interface Invoice {
  id: ID
  workspaceId: ID
  number: string
  title?: string
  currency: string
  issueDate: string
  dueDate: string
  items: LineItem[]
  notes?: string
  terms?: string
  /** false = still a draft */
  issued: boolean
  voided?: boolean
  sentAt?: string
  sentTo?: string
  quoteId?: ID
  createdAt: string
  updatedAt: string
}

export type QuoteStatus = 'draft' | 'sent' | 'accepted' | 'declined' | 'expired' | 'converted'

export interface Quote {
  id: ID
  workspaceId: ID
  number: string
  title?: string
  currency: string
  issueDate: string
  validUntil: string
  items: LineItem[]
  notes?: string
  terms?: string
  status: Exclude<QuoteStatus, 'expired' | 'converted'>
  invoiceId?: ID
  sentAt?: string
  createdAt: string
  updatedAt: string
}

export type ContractStatus = 'draft' | 'sent' | 'signed' | 'active' | 'expired' | 'terminated'

export interface Contract {
  id: ID
  workspaceId: ID
  title: string
  status: ContractStatus
  value?: number
  currency: string
  startDate?: string
  endDate?: string
  signedAt?: string
  body?: string
  createdAt: string
  updatedAt: string
}

export type PaymentLinkStatus = 'active' | 'paid' | 'expired' | 'disabled'

export interface PaymentLink {
  id: ID
  workspaceId: ID
  title: string
  amount: number
  currency: string
  url: string
  /** 'whop' = created through the Whop API by this app; 'manual' = a link pasted from any provider */
  provider: 'whop' | 'manual'
  providerRef?: string
  invoiceId?: ID
  status: PaymentLinkStatus
  createdAt: string
  updatedAt: string
}

export type PaymentStatus = 'succeeded' | 'pending' | 'failed' | 'refunded'

export interface Payment {
  id: ID
  workspaceId: ID
  amount: number
  currency: string
  date: string
  method: string
  reference?: string
  status: PaymentStatus
  invoiceId?: ID
  paymentLinkId?: ID
  /** provider + provider event id when the payment came from a verified webhook (idempotency) */
  source?: { provider: string; eventId: string }
  notes?: string
  createdAt: string
  updatedAt: string
}

// ---- documents -------------------------------------------------------------------------------------------------------

export interface DocFolder {
  id: ID
  workspaceId: ID
  name: string
  parentId?: ID
  createdAt: string
  updatedAt: string
}

export interface DocItem {
  id: ID
  workspaceId: ID
  name: string
  /** IndexedDB blob id (src/services/storage/fileStorage) */
  fileId: string
  size: number
  mime: string
  folderId?: ID
  tags: string[]
  description?: string
  /** e.g. 'invoice' | 'contract' | 'quote' when generated from or attached to a billing object */
  category?: string
  createdAt: string
  updatedAt: string
  createdBy?: ID
}

// ---- custom pages ----------------------------------------------------------------------------------------------------

export interface PageSection {
  id: ID
  title: string
  columns: 1 | 2 | 3
  fieldIds: string[]
  collapsed?: boolean
}

export interface CustomPage {
  id: ID
  workspaceId: ID
  moduleId: ID
  name: string
  sections: PageSection[]
  createdAt: string
  updatedAt: string
}
