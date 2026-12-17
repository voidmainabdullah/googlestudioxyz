import { AppLink } from '#/components/layout/AppLink'
import { Card } from '#/components/ui/misc'
import { Icon } from '#/components/ui/Icon'

const LINKS = [
  { to: '/integrations', icon: 'LayoutGrid', label: 'Apps', about: 'Connect Google Calendar, Meet, Zoom, WhatsApp, Zendesk, Stripe, email providers and more.' },
  { to: '/integrations?tab=email', icon: 'Mail', label: 'Email', about: 'Sending provider, inbound address, email automations and history.' },
  { to: '/whatsapp', icon: 'MessageSquare', label: 'WhatsApp inbox', about: 'Conversations with contacts on your WhatsApp Business number.' },
  { to: '/support', icon: 'LifeBuoy', label: 'Support tickets', about: 'Tickets, assignment, notes and Zendesk sync rules.' },
  { to: '/integrations?tab=auto-replies', icon: 'Reply', label: 'Module auto-replies', about: 'The email and WhatsApp message each module sends to new records.' },
  { to: '/integrations?tab=forms', icon: 'FormInput', label: 'Form automation', about: 'Confirmation messages and records created from form submissions.' },
  { to: '/integrations?tab=webhooks', icon: 'Webhook', label: 'Webhooks', about: 'The URLs providers call, and the env vars they need.' },
]

/** Workspace settings > Integrations: a map of where each integration setting lives. */
export function IntegrationsSettingsPane() {
  return (
    <div>
      <h2 className="mb-1 text-[17px] font-semibold">Integrations</h2>
      <p className="mb-4 text-[13px] text-muted">Connections and messaging settings for your CRM. Disconnecting an integration never deletes CRM data.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {LINKS.map((l) => (
          <AppLink key={l.to} to={l.to} className="block">
            <Card className="flex h-full items-start gap-3 p-4 hover:bg-subtle">
              <Icon name={l.icon} size={18} />
              <div>
                <div className="text-[14px] font-medium">{l.label}</div>
                <div className="text-xs text-muted">{l.about}</div>
              </div>
            </Card>
          </AppLink>
        ))}
      </div>
    </div>
  )
}
