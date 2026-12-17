import { api } from '#/lib/api'
import type { ConnectorDefinition, ConnectorState, IntegrationEvent } from '#/lib/integrations/types'
import type { SupportSettings, Ticket, TicketEvent } from '#/lib/integrations/support'

/** Typed calls to /api/integrations/*. Every call carries the user's session; the server never returns credentials. */
const base = '/api/integrations'

export interface ConnectorsResponse {
  definitions: ConnectorDefinition[]
  states: ConnectorState[]
}

export interface MessageTemplate {
  id: string
  channel: 'email' | 'whatsapp'
  module_ref: string | null
  name: string
  subject: string | null
  body: string
  wa_template_name: string | null
  wa_language: string | null
  wa_params: string[]
  updated_at: string
}

export interface AutomationRule {
  id: string
  channel: 'email' | 'whatsapp'
  name: string
  trigger: 'record.created' | 'form.submitted' | 'email.inbound' | 'whatsapp.inbound'
  module_ref: string | null
  form_ref: string | null
  template_id: string | null
  recipient_field: string | null
  conditions: Record<string, unknown>
  enabled: boolean
}

export interface AutomationRun {
  id: string
  rule_id: string | null
  channel: string
  trigger: string
  recipient: string | null
  status: 'pending' | 'sent' | 'failed' | 'skipped'
  detail: string | null
  created_at: string
}

export interface AutomationData {
  templates: MessageTemplate[]
  rules: AutomationRule[]
  runs: AutomationRun[]
  active: { email: boolean; whatsapp: boolean }
}

export interface Conversation {
  id: string
  phone_number_id: string
  wa_id: string
  profile_name: string | null
  contact_ref: string | null
  contact_label: string | null
  company_ref: string | null
  last_message_at: string | null
  last_inbound_at: string | null
  last_preview: string | null
  unread: number
}

export interface WaMessage {
  id: string
  direction: 'in' | 'out'
  type: string
  body: string | null
  media_id: string | null
  media_mime: string | null
  media_name: string | null
  template_name: string | null
  status: 'pending' | 'sent' | 'delivered' | 'read' | 'failed' | 'received'
  error: string | null
  source: string
  created_at: string
}

export interface WaTemplate {
  id?: string
  name: string
  status: string
  category: string
  language: string
  components?: { type: string; text?: string; format?: string }[]
}

export type OutgoingWa =
  | { type: 'text'; text: string }
  | { type: 'template'; name: string; language: string; bodyParams?: string[] }
  | { type: 'media'; kind: 'image' | 'video' | 'audio' | 'document'; mediaId: string; caption?: string; filename?: string; mime?: string }

export interface EmailLog {
  id: string
  direction: 'in' | 'out'
  provider: string
  from_address: string | null
  to_address: string
  subject: string | null
  status: 'pending' | 'sent' | 'failed' | 'received'
  error: string | null
  source: string
  created_at: string
}

export const integrationsApi = {
  connectors: () => api<ConnectorsResponse>(`${base}/connectors`),
  events: (id: string) => api<{ events: IntegrationEvent[] }>(`${base}/connectors/${id}/events`),
  connect: (id: string, fields: Record<string, string> = {}) => api<{ url?: string; redirectUri?: string }>(`${base}/connectors/${id}/connect`, { body: { fields } }),
  test: (id: string) => api<{ detail: string }>(`${base}/connectors/${id}/test`, { method: 'POST' }),
  savePrefs: (id: string, syncPrefs: Record<string, boolean | string>) => api<{ syncPrefs: Record<string, boolean | string> }>(`${base}/connectors/${id}/prefs`, { body: { syncPrefs } }),
  disconnect: (id: string) => api(`${base}/connectors/${id}/disconnect`, { method: 'POST' }),

  whatsappSignup: (b: { code: string; wabaId?: string; phoneNumberId?: string }) => api<{ accountLabel: string }>(`${base}/whatsapp/embedded-signup`, { body: b }),
  conversations: () => api<{ conversations: Conversation[] }>(`${base}/whatsapp/conversations`),
  messages: (id: string) => api<{ conversation: Conversation; messages: WaMessage[] }>(`${base}/whatsapp/conversations/${id}/messages`),
  linkConversation: (id: string, b: { contactRef: string | null; contactLabel?: string | null; companyRef?: string | null }) => api(`${base}/whatsapp/conversations/${id}/link`, { body: b }),
  linkConversations: (items: { id: string; contactRef: string; contactLabel?: string; companyRef?: string | null }[]) => api<{ linked: number }>(`${base}/whatsapp/conversations/link-batch`, { body: { items } }),
  sendWhatsApp: (b: { to: string; message: OutgoingWa; contactRef?: string | null; contactLabel?: string | null; recordRef?: string | null }) => api<{ conversationId: string }>(`${base}/whatsapp/send`, { body: b }),
  uploadWhatsAppMedia: (file: File) => {
    const form = new FormData()
    form.set('file', file)
    return api<{ media: { id: string; kind: 'image' | 'video' | 'audio' | 'document'; mime: string; name: string } }>(`${base}/whatsapp/media`, { form })
  },
  whatsappTemplates: () => api<{ templates: WaTemplate[] }>(`${base}/whatsapp/templates`),
  createWhatsAppTemplate: (b: { name: string; language: string; category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION'; body: string; examples?: string[] }) => api(`${base}/whatsapp/templates`, { body: b }),

  sendEmail: (b: { to: string; subject: string; text: string; html?: string; contactRef?: string | null; recordRef?: string | null; moduleRef?: string | null; source?: 'manual' | 'form_confirmation' }) => api<{ id: string | null; provider: string }>(`${base}/email/send`, { body: b }),
  emailLog: () => api<{ messages: EmailLog[] }>(`${base}/email/messages`),

  automation: () => api<AutomationData>(`${base}/automation`),
  saveTemplate: (t: Record<string, unknown>) => api<{ template: MessageTemplate }>(`${base}/automation/templates`, { body: t }),
  deleteTemplate: (id: string) => api(`${base}/automation/templates/${id}`, { method: 'DELETE' }),
  saveRule: (r: Record<string, unknown>) => api<{ rule: AutomationRule }>(`${base}/automation/rules`, { body: r }),
  deleteRule: (id: string) => api(`${base}/automation/rules/${id}`, { method: 'DELETE' }),
  runRule: (b: { ruleId: string; recordRef: string; to: string; vars: Record<string, string>; moduleRef?: string | null; contactRef?: string | null; contactLabel?: string | null }) => api<{ result: { status: string; detail: string } }>(`${base}/automation/run`, { body: b }),

  supportSettings: () => api<{ settings: SupportSettings; zendesk: { connected: boolean; status: string | null; lastSyncAt: string | null; lastError: string | null }; emailActive: boolean }>(`${base}/support/settings`),
  saveSupportSettings: (s: Partial<SupportSettings>) => api<{ settings: SupportSettings }>(`${base}/support/settings`, { body: s }),
  tickets: (q: Record<string, string | undefined>) => {
    const sp = new URLSearchParams()
    for (const [k, v] of Object.entries(q)) if (v) sp.set(k, v)
    return api<{ tickets: Ticket[] }>(`${base}/support/tickets${sp.size ? `?${sp}` : ''}`)
  },
  ticket: (id: string) => api<{ ticket: Ticket; events: TicketEvent[] }>(`${base}/support/tickets/${id}`),
  createTicket: (t: Record<string, unknown>) => api<{ ticket: Ticket; warning?: string }>(`${base}/support/tickets`, { body: t }),
  updateTicket: (id: string, p: Record<string, unknown>) => api<{ ticket: Ticket; warning?: string }>(`${base}/support/tickets/${id}/update`, { body: p }),
  comment: (id: string, b: { kind: 'comment' | 'note'; body: string; emailRequester?: boolean }) => api<{ event: TicketEvent; warnings: string[] }>(`${base}/support/tickets/${id}/comments`, { body: b }),
  attach: (id: string, file: File) => {
    const form = new FormData()
    form.set('file', file)
    return api<{ event: TicketEvent }>(`${base}/support/tickets/${id}/attachments`, { form })
  },
  attachmentUrl: (eventId: string) => api<{ url: string }>(`${base}/support/attachments/${eventId}`),
  linkTickets: (items: { id: string; contactRef: string; contactLabel?: string; companyRef?: string | null; companyLabel?: string | null }[]) => api<{ linked: number }>(`${base}/support/link`, { body: { items } }),
  syncZendesk: () => api<{ report: { pulled: number; created: number; updated: number; pushed: number; conflicts: number; comments: number; skipped: number; errors: string[] } }>(`${base}/support/zendesk/sync`, { method: 'POST' }),
}
