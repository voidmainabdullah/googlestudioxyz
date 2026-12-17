# GeniCRM setup

The app builds, starts and renders with **no credentials**. Pages that need a backend show a "Setup required" card naming the missing
variable; nothing is ever simulated (no fake login, payment, credit grant or upload). Local CRM data keeps working without any of this.

## 1. Environment variables

On Whop these arrive as Worker secrets and are read from `process.env` **per request** (never at module load), so nothing needs a `.env` file. The public Supabase URL and anon key fall back to built-in public values (`src/genius/supabaseConfig.ts`). Everything else is a server secret and never lives in source.

| Variable | Needed for |
|---|---|
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` (or `VITE_*`) | login, sessions, everything account-related (public; built-in fallback) |
| `SUPABASE_SERVICE_ROLE_KEY` | server APIs (credits, storage, billing webhook, owner tools) |
| `OWNER_EMAILS` | bootstrap owner(s) (see §4) |
| `WHOP_WEBHOOK_SECRET` | verifying `/api/billing/webhook` (required for any paid plan to activate) |
| `WHOP_API_KEY` (optional), `BILLING_PROVIDER` (default `whop`), `BILLING_MANAGE_URL` (optional) | checkout/attribution/manage link |
| `GEMINI_API_KEY` (optional `GEMINI_MODEL`) | Geni assistant **and** Genius Studio: Gemini is the only AI provider |
| `SITE_URL` (optional) | fallback public origin |

## 2. Database — run in order (Supabase SQL editor or `psql -v ON_ERROR_STOP=1 -f`)

All migrations are idempotent.

1. `supabase/migrations/0001_profiles_roles.sql` — profiles, `user_roles`, signup trigger
2. `0002_plans_features_audit.sql` — plans, feature matrix, limits, audit log
3. `0003_credits.sql` — credit ledger, free-forever grants, reserve/commit/release/refund/expire
4. `0004_storage.sql` — storage quota, `user_files`, private `user-files` bucket + Storage RLS
5. `0005_billing_pricing.sql` — subscriptions, webhook events, pricing editor tables, `run_maintenance()`
6. `0006_geni.sql` — Geni conversations/messages/executions
7. `0007_provisioning_seed.sql` — backfill existing users, seed data
8. `0008_pricing_live_tokens.sql` — seeded pricing rows use live `{credits}` / `{storage}` / `{free_credits}` tokens (only rows still equal to the seed text are touched)

Existing users receive up to 15 free credits on backfill (the free schedule is configurable in the owner dashboard).

## 3. Supabase dashboard

- **Auth > Providers:** enable Email (confirm email ON), Google and GitHub (add their client id/secret; callback is Supabase's `https://<project>.supabase.co/auth/v1/callback`).
- **Auth > URL configuration:** Site URL = your production origin. Redirect URLs: `https://<prod>/auth/callback`, `https://<prod>/reset-password`, and the same for your dev/preview origin (and `http://localhost:*`).
- **Auth > Sign In / Providers:** enable **manual linking** (needed by the "Link Google/GitHub" buttons in Settings).
- **Auth > Email templates:** use "GeniCRM" wording for Confirm signup, Reset password, Magic link and Change email.
- **Storage:** the `user-files` bucket is created by migration 0004 (private). Raise the project's global upload limit if you want files larger than the bucket's 100 MB cap.

## 4. First owner

Set `OWNER_EMAILS=you@example.com`; that account becomes owner at its next sign-in once the email is verified. Or run SQL (service role / SQL editor only — clients cannot write `user_roles`):

```sql
insert into public.user_roles (user_id, role)
select id, 'owner' from auth.users where email = 'you@example.com'
on conflict do nothing;
```

Then open `/owner` to edit plans, the feature matrix, limits, AI action costs, free-credit settings and the pricing page. Every section has
its own Save, and the sticky bar at the bottom saves (or saves and publishes) everything at once.

What applies when: **prices, monthly credits, storage, limits, feature-matrix cells, AI action costs and free-credit settings apply as soon as
they are saved** (they are read from the database on every request; nothing is cached). Only the *wording* of the pricing page (headline, badges,
button text, feature rows) is a draft until you press **Publish**. A feature row can contain live tokens such as `{credits}`, `{storage}`,
`{free_credits}`, `{free_every}`, `{free_days}` or any limit id (`{daily_ai_operations}`): they always show the plan's current saved values, even
on the published page. The daily AI-operation limit (`daily_ai_operations`) is enforced when credits are reserved for Studio / Geni.

## 5. Billing (Whop)

1. In Whop create one plan per paid tier and interval (e.g. Plus monthly, Plus yearly, Business monthly, Business yearly).
2. In `/owner` > Plans, paste each Whop plan id into the matching "provider plan id (monthly / yearly)" field.
3. Whop dashboard > Webhooks: URL `https://<prod>/api/billing/webhook`; copy the signing secret into `WHOP_WEBHOOK_SECRET`.
4. Credits are granted only after a verified payment event, once per payment (idempotent on provider + event id and on the payment id).

Until `WHOP_WEBHOOK_SECRET` and plan ids exist, paid buttons say "Billing not configured". **Verify with a real test payment:** the exact Whop
webhook payload/field names were written from documentation and unit tests, not from a live event.

## 6. Scheduled maintenance

Free-grant claims also happen lazily when a user opens the app; the schedule just covers idle users and expiry:

```sql
create extension if not exists pg_cron;
select cron.schedule('genicrm-maintenance', '*/15 * * * *', $$select public.run_maintenance()$$);
```

## 7. Tests

- `bun run test` — unit tests (credit schedule/ledger math, idempotency, storage quota, feature gates, plan validation, webhook signature + idempotency, subscription state machine, yearly price text, Geni tools/outcomes).
- `supabase/tests/*.sql` — run on a staging Supabase project; see `supabase/tests/README.md` (`concurrency.sh` needs `psql` and `DATABASE_URL`).
- `bunx tsc --noEmit`, `bun run build`.
