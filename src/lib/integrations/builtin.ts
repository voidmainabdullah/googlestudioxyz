import { registerConnector } from './registry'

/**
 * Built-in connector descriptions. Feature modules (meetings, calendar, payments) may call registerConnector again with the same id
 * to refine one; fields they set win, the rest is kept.
 */
const STORE = ['INTEGRATIONS_ENCRYPTION_KEY']

// ---------------------------------------------------------------- email providers (operator account, configured by env)
const emailSync = [
  { id: 'log_outbound', label: 'Keep a copy of every sent email', description: 'Shown in the email history and on the contact timeline.', type: 'boolean' as const, default: true },
  { id: 'inbound_to_ticket', label: 'Turn inbound email into support tickets', description: 'Replies to "[Ticket #N]" are added to that ticket.', type: 'boolean' as const, default: false },
]
const emailBase = { category: 'email' as const, auth: 'env' as const, optionalEnv: ['EMAIL_REPLY_TO'], syncOptions: emailSync, appPath: '/integrations?tab=email', permissions: ['Send email from your verified sender address', 'Receive inbound email posted to your private inbound URL'], disconnectNote: 'Automations stop sending email. Sent and received email history stays in Zedue.' }

registerConnector({ ...emailBase, id: 'resend', name: 'Resend', icon: 'Send', order: 1, description: 'Transactional email through Resend.', requiredEnv: ['RESEND_API_KEY', 'EMAIL_FROM'], docsUrl: 'https://resend.com/docs' })
registerConnector({ ...emailBase, id: 'sendgrid', name: 'SendGrid', icon: 'Mail', order: 2, description: 'Email through Twilio SendGrid, with Inbound Parse for replies.', requiredEnv: ['SENDGRID_API_KEY', 'EMAIL_FROM'], docsUrl: 'https://docs.sendgrid.com' })
registerConnector({ ...emailBase, id: 'postmark', name: 'Postmark', icon: 'MailCheck', order: 3, description: 'Email through Postmark, with inbound webhooks.', requiredEnv: ['POSTMARK_SERVER_TOKEN', 'EMAIL_FROM'], docsUrl: 'https://postmarkapp.com/developer' })
registerConnector({ ...emailBase, id: 'mailgun', name: 'Mailgun', icon: 'Inbox', order: 4, description: 'Email through Mailgun, with signed inbound routes.', requiredEnv: ['MAILGUN_API_KEY', 'MAILGUN_DOMAIN', 'EMAIL_FROM'], optionalEnv: ['MAILGUN_REGION', 'MAILGUN_WEBHOOK_SIGNING_KEY', 'EMAIL_REPLY_TO'], docsUrl: 'https://documentation.mailgun.com' })

// ---------------------------------------------------------------- WhatsApp Business (Meta Embedded Signup)
registerConnector({
  id: 'whatsapp',
  name: 'WhatsApp Business',
  category: 'messaging',
  icon: 'MessageSquare',
  order: 1,
  auth: 'embedded_signup',
  description: 'Connect your own WhatsApp Business number through Meta. Messaging is billed by Meta to your business account.',
  requiredEnv: ['META_APP_ID', 'META_APP_SECRET', 'WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID', 'WHATSAPP_WEBHOOK_VERIFY_TOKEN', ...STORE],
  optionalEnv: ['META_GRAPH_API_VERSION'],
  permissions: ['Manage your WhatsApp Business account (whatsapp_business_management)', 'Send and receive messages (whatsapp_business_messaging)', 'Read and create message templates'],
  syncOptions: [
    { id: 'link_contacts', label: 'Link conversations to contacts by phone number', type: 'boolean', default: true },
    { id: 'mark_read', label: 'Send read receipts when you open a conversation', type: 'boolean', default: false },
  ],
  disconnectNote: 'Zedue stops receiving messages and the stored access token is deleted. Conversations, messages and templates you sent stay in Zedue; your WhatsApp account and Meta billing are untouched.',
  docsUrl: 'https://developers.facebook.com/docs/whatsapp/embedded-signup',
  appPath: '/whatsapp',
})

// ---------------------------------------------------------------- calendars and meetings (OAuth)
const GOOGLE = { authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token', clientIdEnv: 'GOOGLE_CLIENT_ID', clientSecretEnv: 'GOOGLE_CLIENT_SECRET', authorizeParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' }, tokenAuth: 'body' as const }

registerConnector({
  id: 'google_calendar',
  name: 'Google Calendar',
  category: 'calendar',
  icon: 'CalendarDays',
  auth: 'oauth',
  description: 'Put CRM meetings on your Google Calendar and block booking slots when you are busy.',
  requiredEnv: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', ...STORE],
  oauth: { ...GOOGLE, scopes: ['openid', 'email', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.readonly'] },
  permissions: ['See your email address', 'Create, change and delete events on your calendars', 'See your calendars (busy times)'],
  syncOptions: [
    { id: 'push_meetings', label: 'Add CRM meetings to Google Calendar', type: 'boolean', default: true },
    { id: 'busy_blocking', label: 'Block booking slots when the calendar is busy', type: 'boolean', default: true },
  ],
  disconnectNote: 'Events already on your calendar and meetings in Zedue are kept.',
  docsUrl: 'https://developers.google.com/calendar/api',
  appPath: '/bookings',
})

registerConnector({
  id: 'google_meet',
  name: 'Google Meet',
  category: 'meetings',
  icon: 'Users',
  auth: 'oauth',
  description: 'Generate Google Meet links for CRM meetings and bookings.',
  requiredEnv: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', ...STORE],
  oauth: { ...GOOGLE, scopes: ['openid', 'email', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/meetings.space.created'] },
  permissions: ['See your email address', 'Create calendar events with Meet conferencing', 'Create Meet spaces'],
  syncOptions: [{ id: 'send_invites', label: 'Email calendar invitations to participants', type: 'boolean', default: true }],
  disconnectNote: 'Existing Meet links and meetings stay in Zedue.',
  docsUrl: 'https://developers.google.com/meet/api',
  appPath: '/meetings',
})

registerConnector({
  id: 'zoom',
  name: 'Zoom',
  category: 'meetings',
  icon: 'Camera',
  auth: 'oauth',
  description: 'Create Zoom meetings with links, IDs and passcodes from CRM records and bookings.',
  requiredEnv: ['ZOOM_CLIENT_ID', 'ZOOM_CLIENT_SECRET', ...STORE],
  oauth: { authorizeUrl: 'https://zoom.us/oauth/authorize', tokenUrl: 'https://zoom.us/oauth/token', scopes: [], clientIdEnv: 'ZOOM_CLIENT_ID', clientSecretEnv: 'ZOOM_CLIENT_SECRET', tokenAuth: 'basic' },
  permissions: ['Create, update and delete your Zoom meetings', 'See your Zoom profile'],
  syncOptions: [{ id: 'waiting_room', label: 'Enable the waiting room on new meetings', type: 'boolean', default: true }],
  disconnectNote: 'Meetings already created stay on Zoom and in Zedue.',
  docsUrl: 'https://developers.zoom.us/docs/integrations/oauth/',
  appPath: '/meetings',
})

// ---------------------------------------------------------------- support
registerConnector({
  id: 'zendesk',
  name: 'Zendesk',
  category: 'support',
  icon: 'LifeBuoy',
  auth: 'credentials',
  description: 'Sync Zendesk tickets and requesters with Zedue tickets, contacts and companies.',
  requiredEnv: [...STORE],
  optionalEnv: ['ZENDESK_SUBDOMAIN', 'ZENDESK_EMAIL', 'ZENDESK_API_TOKEN', 'ZENDESK_WEBHOOK_SIGNING_SECRET'],
  configFields: [
    { id: 'subdomain', label: 'Zendesk subdomain', type: 'text', required: true, placeholder: 'yourcompany', hint: 'The part before .zendesk.com' },
    { id: 'email', label: 'Agent email', type: 'email', required: true, placeholder: 'agent@yourcompany.com' },
    { id: 'api_token', label: 'API token', type: 'password', required: true, secret: true, hint: 'Admin Center > Apps and integrations > Zendesk API > Add API token' },
    { id: 'webhook_secret', label: 'Webhook signing secret (optional)', type: 'password', secret: true, hint: 'For instant updates: the signing secret of the Zendesk webhook pointing at your Zedue webhook URL' },
  ],
  syncOptions: [
    { id: 'direction', label: 'Sync direction', type: 'select', default: 'two_way', options: [{ value: 'pull', label: 'Zendesk → Zedue' }, { value: 'push', label: 'Zedue → Zendesk' }, { value: 'two_way', label: 'Both ways' }] },
    { id: 'conflict', label: 'When a ticket changed on both sides', type: 'select', default: 'newest_wins', options: [{ value: 'newest_wins', label: 'Most recent change wins' }, { value: 'zendesk_wins', label: 'Zendesk wins' }, { value: 'native_wins', label: 'Zedue wins' }] },
    { id: 'dedupe', label: 'Match existing tickets by', type: 'select', default: 'requester_subject', options: [{ value: 'zendesk_id', label: 'Zendesk ticket id only' }, { value: 'requester_subject', label: 'Zendesk id, then requester email + subject' }] },
    { id: 'import_closed', label: 'Import solved and closed tickets', type: 'boolean', default: false },
    { id: 'sync_comments', label: 'Sync public replies and internal notes', type: 'boolean', default: true },
  ],
  permissions: ['Read and update tickets and comments', 'Read requesters (users) and organizations', 'Create tickets for Zedue tickets when pushing'],
  disconnectNote: 'Synced tickets, comments and links to contacts stay in Zedue. Nothing is deleted in Zendesk.',
  docsUrl: 'https://developer.zendesk.com/api-reference/',
  appPath: '/support',
})

// ---------------------------------------------------------------- payment providers (operator account, configured by env)
const paySync = [{ id: 'track_payments', label: 'Track payment status on invoices and payment links', type: 'boolean' as const, default: true }]
registerConnector({ id: 'stripe', name: 'Stripe', category: 'payments', icon: 'CreditCard', order: 1, auth: 'env', description: 'Payment links and invoice payments through your Stripe account.', requiredEnv: ['STRIPE_SECRET_KEY'], optionalEnv: ['STRIPE_WEBHOOK_SECRET'], permissions: ['Create payment links and checkout sessions', 'Read payment status'], syncOptions: paySync, disconnectNote: 'Invoices and payment history stay in Zedue.', docsUrl: 'https://docs.stripe.com/keys' })
registerConnector({ id: 'paypal', name: 'PayPal', category: 'payments', icon: 'Wallet', order: 2, auth: 'env', description: 'Invoice payments through PayPal Checkout.', requiredEnv: ['PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET'], optionalEnv: ['PAYPAL_ENV'], permissions: ['Create orders and invoices', 'Read payment status'], syncOptions: paySync, disconnectNote: 'Invoices and payment history stay in Zedue.', docsUrl: 'https://developer.paypal.com/api/rest/' })
registerConnector({ id: 'whop_payments', name: 'Whop', category: 'payments', icon: 'Store', order: 3, auth: 'env', description: 'Charge customers with Whop checkout links.', requiredEnv: ['CRM_WHOP_API_KEY'], permissions: ['Create checkout links for your Whop plans', 'Read payment status'], syncOptions: paySync, disconnectNote: 'Invoices and payment history stay in Zedue.', docsUrl: 'https://docs.whop.com' })
