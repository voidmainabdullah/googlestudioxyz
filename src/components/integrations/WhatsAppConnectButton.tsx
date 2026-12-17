import { useState } from 'react'
import { Button } from '#/components/ui/Button'
import { errorMessage } from '#/lib/api'
import { integrationsApi } from '#/services/integrations/client'
import { toast } from '#/utils/toast'

/**
 * "Connect WhatsApp": Meta's Embedded Signup. The Facebook JS SDK opens Meta's own popup where the customer logs in, picks or
 * creates their WhatsApp Business account and number (billing stays on their Meta account). Meta then hands us a one-time code;
 * the server exchanges it, stores the token encrypted, subscribes webhooks and registers the number. No API key is copied.
 */
interface FbSdk {
  init: (o: { appId: string; autoLogAppEvents?: boolean; xfbml?: boolean; version: string }) => void
  login: (cb: (r: { authResponse?: { code?: string } | null; status?: string }) => void, o: Record<string, unknown>) => void
}
declare global {
  interface Window {
    FB?: FbSdk
    fbAsyncInit?: () => void
  }
}

let sdk: Promise<FbSdk> | null = null
function loadSdk(appId: string, version: string): Promise<FbSdk> {
  sdk ??= new Promise<FbSdk>((resolve, reject) => {
    if (window.FB) {
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version })
      return resolve(window.FB)
    }
    window.fbAsyncInit = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version })
      resolve(window.FB!)
    }
    const s = document.createElement('script')
    s.src = 'https://connect.facebook.net/en_US/sdk.js'
    s.async = true
    s.defer = true
    s.crossOrigin = 'anonymous'
    s.onerror = () => {
      sdk = null
      reject(new Error('The Facebook SDK could not be loaded. Check that connect.facebook.net is not blocked by an extension or network policy.'))
    }
    document.body.appendChild(s)
  })
  return sdk
}

const fromFacebook = (origin: string) => {
  try {
    return /(^|\.)facebook\.com$/.test(new URL(origin).hostname)
  } catch {
    return false
  }
}

export function WhatsAppConnectButton({ appId, configId, graphVersion, reconnect, onConnected }: { appId: string; configId: string; graphVersion: string; reconnect?: boolean; onConnected: () => void }) {
  const [busy, setBusy] = useState(false)

  const start = async () => {
    // Meta only runs the signup on a domain listed under "Allowed Domains for the JavaScript SDK"; the editor preview and a page inside an iframe are not on that list
    if (window.self !== window.top) return toast.error('Open the site itself to connect WhatsApp', 'This page is inside the editor preview. Open https://momentum-lab-p72xiydk.whop.site in its own tab and press Connect WhatsApp there.')
    setBusy(true)
    let fb: FbSdk
    try {
      fb = await loadSdk(appId, graphVersion)
    } catch (e) {
      setBusy(false)
      return toast.error('Could not start WhatsApp signup', errorMessage(e))
    }
    const session: { wabaId?: string; phoneNumberId?: string; cancelledAt?: string; error?: string } = {}
    const onMessage = (ev: MessageEvent) => {
      if (!fromFacebook(ev.origin)) return
      try {
        const d = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data
        if (d?.type !== 'WA_EMBEDDED_SIGNUP') return
        if (String(d.event).startsWith('FINISH')) {
          session.wabaId = d.data?.waba_id
          session.phoneNumberId = d.data?.phone_number_id
        } else if (d.event === 'CANCEL') session.cancelledAt = d.data?.current_step
        else if (d.event === 'ERROR') session.error = d.data?.error_message
      } catch {
        /* not a signup message */
      }
    }
    window.addEventListener('message', onMessage)
    const done = () => {
      window.removeEventListener('message', onMessage)
      setBusy(false)
    }
    fb.login(
      (res) => {
        const code = res.authResponse?.code
        if (!code) {
          done()
          if (session.error) toast.error('WhatsApp signup failed', session.error)
          else toast.info('WhatsApp signup was not finished', session.cancelledAt ? `Stopped at: ${session.cancelledAt}` : undefined)
          return
        }
        // the session-info message can arrive just after the login callback
        window.setTimeout(() => {
          integrationsApi
            .whatsappSignup({ code, wabaId: session.wabaId, phoneNumberId: session.phoneNumberId })
            .then((r) => {
              toast.success('WhatsApp connected', r.accountLabel)
              onConnected()
            })
            .catch((e) => toast.error('WhatsApp could not be connected', errorMessage(e)))
            .finally(done)
        }, 600)
      },
      {
        config_id: configId,
        response_type: 'code',
        override_default_response_type: true,
        // exactly what Meta's Embedded Signup page generates for this configuration (flow version v4)
        extras: { version: 'v4', setup: { business: { id: null, name: null, email: null, phone: { code: null, number: null }, website: null, address: { streetAddress1: null, streetAddress2: null, city: null, state: null, zipPostal: null, country: null }, timezone: null }, phone: { displayName: null, category: null, description: null }, preVerifiedPhone: { ids: null }, solutionID: null, whatsAppBusinessAccount: { ids: null } }, sessionInfoVersion: '3' },
      },
    )
  }

  return (
    <Button variant="primary" icon="MessageSquare" disabled={busy} onClick={() => void start()}>
      {busy ? 'Waiting for Meta…' : reconnect ? 'Reconnect WhatsApp' : 'Connect WhatsApp'}
    </Button>
  )
}
