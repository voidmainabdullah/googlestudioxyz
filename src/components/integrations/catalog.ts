import type { ConnectorCategory } from '#/lib/integrations/types'

/** Logo and search words for each registered connector id. */
export const CONNECTOR_BRAND: Record<string, { brand: string; keywords?: string }> = {
  resend: { brand: 'resend', keywords: 'email smtp transactional' },
  sendgrid: { brand: 'sendgrid', keywords: 'email twilio inbound parse' },
  postmark: { brand: 'postmark', keywords: 'email inbound' },
  mailgun: { brand: 'mailgun', keywords: 'email inbound routes' },
  whatsapp: { brand: 'whatsapp', keywords: 'meta messaging chat sms business' },
  google_calendar: { brand: 'google_calendar', keywords: 'google calendar events bookings busy' },
  google_meet: { brand: 'google_meet', keywords: 'google video call meeting' },
  zoom: { brand: 'zoom', keywords: 'video call meeting' },
  zendesk: { brand: 'zendesk', keywords: 'support tickets helpdesk' },
  stripe: { brand: 'stripe', keywords: 'payments invoices cards checkout' },
  paypal: { brand: 'paypal', keywords: 'payments invoices checkout' },
  whop_payments: { brand: 'whop', keywords: 'payments checkout plans' },
}

export interface ComingSoonApp {
  id: string
  name: string
  brand: string
  category: ConnectorCategory
  description: string
  keywords?: string
  /** what to use today instead */
  alternative?: { label: string; to: string }
}

/** Apps on the roadmap. They are listed so people can find them, and are never connectable. */
export const COMING_SOON: ComingSoonApp[] = [
  { id: 'gmail', name: 'Gmail', brand: 'gmail', category: 'email', description: 'Send from and sync your Gmail inbox with contacts and deals.', keywords: 'google email inbox', alternative: { label: 'Set up email sending', to: '/integrations?tab=email' } },
  { id: 'slack', name: 'Slack', brand: 'slack', category: 'messaging', description: 'Post CRM notifications and new records to Slack channels.', keywords: 'chat notifications channels', alternative: { label: 'Use outgoing webhooks', to: '/integrations?tab=webhooks' } },
  { id: 'notion', name: 'Notion', brand: 'notion', category: 'other', description: 'Link Notion pages and databases to CRM records.', keywords: 'docs wiki database' },
  { id: 'zapier', name: 'Zapier', brand: 'zapier', category: 'other', description: 'Trigger Zaps from CRM events and create records from 6,000+ apps.', keywords: 'automation workflows no-code', alternative: { label: 'Use webhooks', to: '/integrations?tab=webhooks' } },
  { id: 'hubspot', name: 'HubSpot', brand: 'hubspot', category: 'other', description: 'Import contacts, companies and deals from HubSpot.', keywords: 'crm import migrate', alternative: { label: 'Import a spreadsheet', to: '/import-export' } },
  { id: 'calendly', name: 'Calendly', brand: 'calendly', category: 'calendar', description: 'Create contacts and meetings from Calendly bookings.', keywords: 'scheduling booking', alternative: { label: 'Use Zedue booking pages', to: '/bookings' } },
  { id: 'mailchimp', name: 'Mailchimp', brand: 'mailchimp', category: 'email', description: 'Sync contact lists and audiences with Mailchimp.', keywords: 'newsletter marketing audience' },
  { id: 'google_drive', name: 'Google Drive', brand: 'google_drive', category: 'other', description: 'Attach Drive files to records and keep them in sync.', keywords: 'files storage documents', alternative: { label: 'Open Files', to: '/files' } },
  { id: 'airtable', name: 'Airtable', brand: 'airtable', category: 'other', description: 'Two-way sync between Airtable bases and CRM modules.', keywords: 'spreadsheet database sync' },
  { id: 'shopify', name: 'Shopify', brand: 'shopify', category: 'payments', description: 'Bring Shopify customers and orders into the CRM.', keywords: 'store ecommerce orders' },
]
