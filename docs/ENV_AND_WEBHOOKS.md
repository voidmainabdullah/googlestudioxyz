# Integrations: environment variables, OAuth redirects and webhooks

Everything an operator has to set up so Email, WhatsApp, Zendesk, calendars, meetings and payments work. Set secrets as
server environment variables (Worker secrets in production, `.env` locally). Nothing listed here as a secret is ever sent to the
browser.

`<origin>` below is your public site address: `SITE_URL` when it is set, otherwise the address the request came in on. Set
`SITE_URL` in production so every redirect and webhook URL is stable (no trailing slash), for example `https://crm.example.com`.

The Integrations page shows the exact URLs for your deployment: **Integrations → Webhooks**, and each connector's details.

## 1. Required for every integration

| Variable | Secret | What it is | Where to get it |
|---|---|---|---|
| `INTEGRATIONS_ENCRYPTION_KEY` | yes | Key that encrypts stored access tokens and API keys (AES-256-GCM). At least 32 characters. Changing it makes stored credentials unreadable; everyone then reconnects. | Generate: `openssl rand -base64 32` |
| `SITE_URL` | no | Public origin used in OAuth redirect and webhook URLs. | Your production domain |
| `SUPABASE_URL` / `VITE_SUPABASE_URL` | no | Supabase project URL. | Supabase → Project settings → API |
| `SUPABASE_ANON_KEY` / `VITE_SUPABASE_ANON_KEY` | no | Public anon key. | Supabase → Project settings → API |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | Server-only key; webhooks and the integrations API use it. | Supabase → Project settings → API |

Database: run `supabase/migrations/0250_integrations.sql` (connections, events, email and WhatsApp messages, automations,
support tickets, and the private `support-attachments` storage bucket).

## 2. Email

Pick one provider. Enable it on **Integrations → Email**; enabling one switches the others off.

| Variable | Secret | Provider | Where to get it |
|---|---|---|---|
| `EMAIL_FROM` | no | all | A sender on a domain you verified at the provider, e.g. `GeniCRM <support@example.com>` |
| `EMAIL_REPLY_TO` | no | all (optional) | Address replies should go to, if not `EMAIL_FROM` |
| `RESEND_API_KEY` | yes | Resend | resend.com → API Keys (Sending access). Verify the domain under Domains |
| `SENDGRID_API_KEY` | yes | SendGrid | SendGrid → Settings → API Keys (Mail Send). Verify a sender under Sender Authentication |
| `POSTMARK_SERVER_TOKEN` | yes | Postmark | Postmark → your Server → API Tokens |
| `MAILGUN_API_KEY` | yes | Mailgun | Mailgun → Settings → API Keys (private key) |
| `MAILGUN_DOMAIN` | no | Mailgun | Your sending domain, e.g. `mg.example.com` |
| `MAILGUN_REGION` | no | Mailgun (optional) | `eu` for EU domains; default US |
| `MAILGUN_WEBHOOK_SIGNING_KEY` | yes | Mailgun (optional) | Mailgun → Settings → Webhooks → HTTP webhook signing key. When set, inbound posts must be signed |
| `EMAIL_PROVIDER` | no | optional | `resend`, `sendgrid` or `postmark`: forces which key the booking/meeting mailer uses when several are set |

### Inbound email (replies, auto-replies, email-to-ticket)

Once a provider is enabled, its details show a private inbound URL:

```
POST <origin>/api/webhooks/email/<provider>/<inbound key>
```

`<provider>` is `resend`, `sendgrid`, `postmark` or `mailgun`; the inbound key is random per account and shown only to you.
Point the provider at it:

- **SendGrid:** Settings → Inbound Parse → Add Host & URL. Add the MX record SendGrid shows for the receiving (sub)domain.
- **Postmark:** Server → Default Inbound Stream → Settings → Webhook URL.
- **Mailgun:** Receiving → Create Route → action "Forward" (store and notify) to the URL.
- **Resend:** Resend has no inbound parser of its own here; the URL accepts a generic JSON post (`from`, `to`, `subject`,
  `text`, `html`), so forward from any inbound service or relay that can post JSON.

Inbound mail is logged, matched to contacts, can trigger auto-reply automations, and (when "Turn inbound email into tickets" is on)
creates tickets. Replies whose subject contains `[Ticket #N]` from the ticket's requester are added to that ticket.

## 3. WhatsApp Business (Meta Embedded Signup)

| Variable | Secret | What it is | Where to get it |
|---|---|---|---|
| `META_APP_ID` | no (sent to browser) | Your Meta app id. | developers.facebook.com → My Apps → your Business app → App settings → Basic |
| `META_APP_SECRET` | yes | App secret; exchanges the signup code and verifies webhook signatures. | Same page, "App secret" |
| `WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID` | no (sent to browser) | The Facebook Login for Business configuration used by the signup popup. | App → Facebook Login for Business → Configurations → create one with the "WhatsApp Embedded Signup" variation and permissions `whatsapp_business_management`, `whatsapp_business_messaging` |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | yes | Any random string you choose; Meta echoes it when you subscribe the webhook. | Generate: `openssl rand -hex 24` |
| `META_GRAPH_API_VERSION` | no | Optional Graph API version, e.g. `v24.0` (default). | developers.facebook.com/docs/graph-api/changelog |

Meta app setup:

1. Create a **Business** app and add the **WhatsApp** product. Complete Business Verification and request Advanced Access for
   `whatsapp_business_management` and `whatsapp_business_messaging` (needed for other businesses' numbers).
2. **Facebook Login for Business → Settings:** add `<origin>` to *Allowed domains for the JavaScript SDK* and enable *Login with
   the JavaScript SDK*. Add `<origin>/` to *Valid OAuth Redirect URIs*.
3. **WhatsApp → Configuration → Webhook:**
   - Callback URL: `<origin>/api/webhooks/whatsapp`
   - Verify token: the value of `WHATSAPP_WEBHOOK_VERIFY_TOKEN`
   - Subscribe to the `messages` field (delivers inbound messages and delivery/read statuses).
4. Users then press **Connect WhatsApp** on Integrations → WhatsApp. Messaging is billed by Meta to their own WhatsApp Business
   account.

Every webhook POST is verified with `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with `META_APP_SECRET`). Outside the
24-hour customer-service window only approved message templates can be sent; create and track them from the WhatsApp tab.

## 4. Zendesk

Zendesk is connected per user on Integrations → Connectors with a **subdomain, agent email and API token** (stored encrypted).
No environment variables are required beyond `INTEGRATIONS_ENCRYPTION_KEY`.

| Where | What | Where to get it |
|---|---|---|
| Connector form | API token | Zendesk Admin Center → Apps and integrations → APIs → Zendesk API → enable Token access → Add API token |
| Connector form (optional) | Webhook signing secret | The webhook you create below → "Reveal secret" |
| `ZENDESK_WEBHOOK_SIGNING_SECRET` (optional env) | Fallback signing secret | Same as above, if you prefer one operator-wide secret |
| `ZENDESK_SUBDOMAIN`, `ZENDESK_EMAIL`, `ZENDESK_API_TOKEN` (optional env) | Operator defaults | Only if you run a single shared Zendesk |

Instant updates (optional; otherwise use **Sync now** on Support → Settings):

1. Zendesk Admin Center → Apps and integrations → Webhooks → Create webhook → "Trigger or automation", method POST, JSON.
2. Endpoint URL: the private URL shown in the Zendesk connector details:
   `<origin>/api/webhooks/zendesk/<webhook key>`
3. Copy its signing secret into the connector form.
4. Objects and rules → Triggers → add a trigger "Ticket is Created / Updated" that notifies the webhook.

Sync rules (direction, conflict rule, duplicate matching, closed-ticket import, comment sync) are set on **Support → Settings**.

## 5. Google Calendar and Google Meet (OAuth)

| Variable | Secret | Where to get it |
|---|---|---|
| `GOOGLE_CLIENT_ID` | no | Google Cloud Console → APIs & Services → Credentials → Create OAuth client ID (Web application) |
| `GOOGLE_CLIENT_SECRET` | yes | Same client |

Enable the **Google Calendar API** and **Google Meet REST API**, and configure the OAuth consent screen with the scopes listed on
each connector. Authorized redirect URIs (add all that you use):

- `<origin>/api/integrations/oauth/callback/google_calendar`
- `<origin>/api/integrations/oauth/callback/google_meet`
- `<origin>/api/meetings/oauth/google/callback` (meetings scheduler)

## 6. Zoom (OAuth)

| Variable | Secret | Where to get it |
|---|---|---|
| `ZOOM_CLIENT_ID` | no | marketplace.zoom.us → Develop → Build App → General App (OAuth) → App credentials |
| `ZOOM_CLIENT_SECRET` | yes | Same page |

Redirect / allow-list URLs:

- `<origin>/api/integrations/oauth/callback/zoom`
- `<origin>/api/meetings/oauth/zoom/callback`

Scopes: add the meeting create/read/update/delete and user-profile read scopes in the app's Scopes tab (the app requests
whatever the Zoom app is granted).

## 7. Payments

| Variable | Secret | Provider | Where to get it |
|---|---|---|---|
| `STRIPE_SECRET_KEY` | yes | Stripe | dashboard.stripe.com → Developers → API keys (restricted key with Checkout Sessions + Payment Links write) |
| `STRIPE_WEBHOOK_SECRET` | yes | Stripe (optional) | Developers → Webhooks → your endpoint → Signing secret |
| `PAYPAL_CLIENT_ID` | no | PayPal | developer.paypal.com → Apps & Credentials → your REST app |
| `PAYPAL_CLIENT_SECRET` | yes | PayPal | Same app |
| `PAYPAL_ENV` | no | PayPal | `live` for production; anything else uses the sandbox |
| `WHOP_API_KEY` | yes | Whop | Whop dashboard → Developer → API keys |
| `WHOP_COMPANY_ID` | no | Whop CRM payments | Your Whop business id (`biz_…`) |
| `WHOP_CRM_WEBHOOK_SECRET` | yes | Whop CRM payments | Whop dashboard → Developer → Webhooks → your endpoint's secret (falls back to `WHOP_WEBHOOK_SECRET`) |

Payment webhook URL (Whop CRM payments): `<origin>/api/crm-payment-webhook`, events `payment.succeeded`, `payment.failed`, `payment.pending`, `refund.created`.

## 8. Other endpoints

| URL | Caller | Auth |
|---|---|---|
| `GET/POST <origin>/api/booking-reminders` | Any scheduler every 5–15 min (cron-job.org, GitHub Actions, Cloudflare cron) | `Authorization: Bearer <CRON_SECRET>`; set `CRON_SECRET` (generate with `openssl rand -hex 24`) |
| `<origin>/api/integrations/*` | The app itself | The signed-in user's session |

## 9. Quick reference: every URL to register

| Provider | Field in the provider's console | Value |
|---|---|---|
| Meta / WhatsApp | Webhook callback URL | `<origin>/api/webhooks/whatsapp` |
| Meta / WhatsApp | Verify token | `WHATSAPP_WEBHOOK_VERIFY_TOKEN` |
| Meta | Allowed JS SDK domain / OAuth redirect | `<origin>` / `<origin>/` |
| SendGrid / Postmark / Mailgun / Resend | Inbound URL | `<origin>/api/webhooks/email/<provider>/<inbound key>` (from the app) |
| Zendesk | Webhook endpoint | `<origin>/api/webhooks/zendesk/<webhook key>` (from the app) |
| Google | Authorized redirect URIs | `<origin>/api/integrations/oauth/callback/google_calendar`, `…/google_meet`, `<origin>/api/meetings/oauth/google/callback` |
| Zoom | Redirect URL / allow list | `<origin>/api/integrations/oauth/callback/zoom`, `<origin>/api/meetings/oauth/zoom/callback` |
| Whop | Webhook URL | `<origin>/api/crm-payment-webhook` |
