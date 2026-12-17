-- 0150: CRM payment tracking. Verified Whop webhook events for CRM payment links (not GeniCRM subscription billing).
-- Written only by the server (service role) after signature verification; each owner can read their own rows.
-- Idempotent.

create table if not exists public.crm_payment_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  provider text not null,
  event_id text not null,
  link_ref text not null,
  type text not null check (type in ('succeeded', 'failed', 'pending', 'refunded')),
  amount numeric(14, 2),
  currency text,
  provider_payment_id text,
  occurred_at timestamptz not null default now(),
  payload jsonb,
  created_at timestamptz not null default now(),
  unique (provider, event_id)
);

create index if not exists crm_payment_events_owner_time on public.crm_payment_events (owner_id, occurred_at);

alter table public.crm_payment_events enable row level security;

drop policy if exists crm_payment_events_owner_read on public.crm_payment_events;
create policy crm_payment_events_owner_read on public.crm_payment_events
  for select using (auth.uid() = owner_id);

revoke insert, update, delete on public.crm_payment_events from anon, authenticated;
grant select on public.crm_payment_events to authenticated;
