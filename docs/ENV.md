# Environment variables

What the app reads, what each one turns on, and what happens when it is missing. Secrets are server-only (Worker secrets in
production, `.env` locally) and never reach the browser. Integration variables (email, WhatsApp, Zendesk, calendars, payments)
are listed in [ENV_AND_WEBHOOKS.md](./ENV_AND_WEBHOOKS.md).

The app runs with **none** of these set: CRM data then lives in the browser (local mode, with a banner saying so) and the
features below answer "setup required" instead of failing.

## Accounts and the CRM database

| Variable | Secret | Needed for | When missing |
|---|---|---|---|
| `VITE_SUPABASE_URL` (or `SUPABASE_URL`) | no | Sign-in, `/api/crm`, sync, realtime, migration | Falls back to the built-in public project in `src/genius/supabaseConfig.ts` |
| `VITE_SUPABASE_ANON_KEY` (or `SUPABASE_ANON_KEY`, `VITE_SUPABASE_PUBLISHABLE_KEY`) | no | Same | Same fallback |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | Server jobs and webhooks; Genius's account tools (credit balance, storage usage, file list) | Those Genius tools answer "not available on this server yet" |

The database must have these migrations applied, in order: `supabase/migrations/0450_workspaces.sql`,
`0500_crm_data.sql` (records, modules, objects, versions, change feed in the `supabase_realtime` publication) and
`0550_crm_migration.sql` (migration runs, batches, recovery area). Until they are, `/api/crm` answers `503 database_not_ready`
and the app stays in local mode.

Because of the built-in fallback project, "Supabase env vars absent" in practice means: sign-in works against the fallback
project, and CRM sync works only if that project has the migrations above. If it does not, the app runs in local mode.

## Genius (AI)

| Variable | Secret | Needed for | When missing |
|---|---|---|---|
| `GEMINI_API_KEY` | yes | Genius chat and `/api/genius-data` with `op: "ask"` | `ask` answers `setup_required`; direct `tool` and `plan` calls still work (they need no model) |
| `GEMINI_MODEL` | no | Model id | The default Studio model |
| `GEMINI_TEMPERATURE`, `GEMINI_MAX_OUTPUT_TOKENS`, `GEMINI_TIMEOUT_MS` | no | Tuning | Built-in defaults |

## Owner area, billing and site

| Variable | Secret | Needed for |
|---|---|---|
| `OWNER_EMAILS` | no | Comma-separated emails allowed into `/owner` |
| `WHOP_WEBHOOK_SECRET` | yes | Verifying Whop billing webhooks (`/api/billing/webhook`) |
| `CRM_WHOP_API_KEY` (or `WHOP_API_KEY`) | yes | Creating Whop checkouts and reading memberships |
| `BILLING_MANAGE_URL` | no | "Manage subscription" link |
| `SITE_URL` | no | Stable public origin for redirects and webhook URLs |

## Known leftover

The attachments route (`/api/attachments`) still checks the database feature key `geni` (from `0006_geni.sql`). The legacy
Geni assistant is gone; only the key name remains, so existing plan rows keep working.
