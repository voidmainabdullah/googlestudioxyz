import type { ReactNode } from 'react'
import { CheckCircle2 } from 'lucide-react'
import type { IntegrationStatus } from '#/scheduling/types'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { Button } from '#/components/ui/Button'

function Ok({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-xl border border-line bg-surface p-4">
      <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-success" aria-hidden />
      <div className="min-w-0 flex-1 text-[13px]">
        <div className="font-medium">{title}</div>
        <div className="mt-0.5 text-muted">{children}</div>
      </div>
      {action}
    </div>
  )
}

/** The real state of every server connection booking and meetings depend on; anything missing says exactly which env vars. */
export function IntegrationCards({ status, show = ['email', 'cron', 'zoom', 'google'], onConnect, onDisconnect, busy }: {
  status: IntegrationStatus
  show?: ('email' | 'cron' | 'zoom' | 'google')[]
  onConnect?: (p: 'zoom' | 'google') => void
  onDisconnect?: (p: 'zoom' | 'google') => void
  busy?: string | null
}) {
  const provider = (p: 'zoom' | 'google') => {
    const s = status[p]
    const name = p === 'zoom' ? 'Zoom' : 'Google Calendar & Meet'
    if (!s.configured) {
      return (
        <SetupRequired key={p} title={`${name}: setup required`} missing={s.missing}>
          {p === 'zoom' ? 'Create a Zoom OAuth app (General app, user-managed) and set its credentials on the server.' : 'Create a Google OAuth client (Web application) with the Calendar API enabled and set its credentials on the server.'}
          {' '}Redirect URI: <code className="rounded bg-subtle px-1 py-0.5 font-mono text-[12px] text-fg">{typeof window !== 'undefined' ? window.location.origin : ''}/api/meetings/oauth/{p}/callback</code>.
        </SetupRequired>
      )
    }
    if (!s.connected) {
      return (
        <div key={p} className="flex items-start gap-3 rounded-xl border border-line bg-surface p-4 text-[13px]">
          <div className="min-w-0 flex-1">
            <div className="font-medium">{name}</div>
            <div className="mt-0.5 text-muted">{p === 'zoom' ? 'Connect your Zoom account to create Zoom meetings and attach them to bookings.' : 'Connect Google to create Meet links, put meetings on your Google Calendar and block busy times on your booking page.'}</div>
          </div>
          {onConnect && <Button variant="primary" disabled={busy === p} onClick={() => onConnect(p)}>{busy === p ? 'Opening…' : 'Connect'}</Button>}
        </div>
      )
    }
    return (
      <Ok key={p} title={`${name} connected`} action={onDisconnect && <Button disabled={busy === p} onClick={() => onDisconnect(p)}>Disconnect</Button>}>
        {s.accountEmail ? `Signed in as ${s.accountEmail}.` : 'Authorised.'}
      </Ok>
    )
  }
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {show.map((k) => {
        if (k === 'email') {
          return status.email.configured
            ? <Ok key={k} title="Confirmation emails on">Sent through {status.email.provider}. Invitees get the details, a calendar invite and their reschedule / cancel link.</Ok>
            : <SetupRequired key={k} title="Email: setup required" missing={status.email.missing}>Bookings still work, but no confirmation, reminder or cancellation email is sent until an email provider is configured.</SetupRequired>
        }
        if (k === 'cron') {
          return status.cron.configured
            ? <Ok key={k} title="Reminder endpoint protected">Call <code className="font-mono text-[12px]">POST /api/booking-reminders</code> every 5–15 minutes with <code className="font-mono text-[12px]">Authorization: Bearer $CRON_SECRET</code>.</Ok>
            : <SetupRequired key={k} title="Reminders: setup required" missing={status.cron.missing}>Reminder emails are queued with each booking, but nothing sends them until a cron job calls <code className="font-mono text-[12px]">/api/booking-reminders</code> with this secret.</SetupRequired>
        }
        return provider(k)
      })}
    </div>
  )
}
