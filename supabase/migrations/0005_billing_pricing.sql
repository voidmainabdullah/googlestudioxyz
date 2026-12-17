-- GeniCRM 0005: payment webhook events (idempotency), pricing page configuration.
-- Idempotent and non-destructive. Requires 0004.

-- ---------------------------------------------------------------- payment webhook events
-- One row per provider event. unique (provider, event_id) makes retries and replays harmless.
create table if not exists public.payment_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  event_id text not null,
  event_type text not null,
  status text not null default 'received' check (status in ('received', 'processed', 'ignored', 'failed')),
  user_id uuid references auth.users (id) on delete set null,
  subscription_id uuid references public.user_subscriptions (id) on delete set null,
  payload jsonb not null default '{}'::jsonb,
  error text,
  attempts integer not null default 1,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (provider, event_id)
);
create index if not exists payment_webhook_events_received_idx on public.payment_webhook_events (received_at desc);
alter table public.payment_webhook_events enable row level security;
revoke insert, update, delete on public.payment_webhook_events from anon, authenticated;
drop policy if exists payment_webhook_events_owner_select on public.payment_webhook_events;
create policy payment_webhook_events_owner_select on public.payment_webhook_events for select to authenticated using (public.is_owner());

-- ---------------------------------------------------------------- pricing page configuration
-- The draft lives in pricing_page_config + plan_display (edited by owners). "Publish" copies the whole draft into
-- published_snapshot, which is what the public /pricing page renders.
create table if not exists public.pricing_page_config (
  id boolean primary key default true check (id),
  headline text not null default 'Simple plans that grow with you',
  subheadline text not null default 'Start free. Upgrade when you need more credits, storage and Geni.',
  monthly_label text not null default 'Monthly',
  yearly_label text not null default 'Yearly',
  yearly_note text not null default 'Billed yearly',
  footer_note text not null default '',
  recommended_plan_id uuid references public.plans (id) on delete set null,
  published_snapshot jsonb,
  published_at timestamptz,
  published_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.pricing_page_config enable row level security;
drop policy if exists pricing_page_config_select on public.pricing_page_config;
create policy pricing_page_config_select on public.pricing_page_config for select to authenticated using (public.is_owner());
drop policy if exists pricing_page_config_owner_insert on public.pricing_page_config;
create policy pricing_page_config_owner_insert on public.pricing_page_config for insert to authenticated with check (public.is_owner());
drop policy if exists pricing_page_config_owner_update on public.pricing_page_config;
create policy pricing_page_config_owner_update on public.pricing_page_config for update to authenticated using (public.is_owner()) with check (public.is_owner());
revoke delete on public.pricing_page_config from anon, authenticated;
drop trigger if exists pricing_page_config_set_updated_at on public.pricing_page_config;
create trigger pricing_page_config_set_updated_at before update on public.pricing_page_config for each row execute function public.set_updated_at();
insert into public.pricing_page_config (id) values (true) on conflict (id) do nothing;

create table if not exists public.plan_display (
  plan_id uuid primary key references public.plans (id) on delete cascade,
  subtitle text not null default '',
  description text not null default '',
  price_display_text text,                  -- optional override of the generated price text
  billing_note text not null default '',
  badge_text text not null default '',
  cta_text text not null default 'Get started',
  visible boolean not null default true,
  highlighted boolean not null default false,
  custom_info text not null default '',
  -- ordered rows: [{ "icon": "Check", "label": "…", "highlight": false }, …]
  features jsonb not null default '[]'::jsonb check (jsonb_typeof(features) = 'array'),
  updated_at timestamptz not null default now()
);
alter table public.plan_display enable row level security;
drop policy if exists plan_display_select on public.plan_display;
create policy plan_display_select on public.plan_display for select to authenticated using (public.is_owner());
drop policy if exists plan_display_owner_insert on public.plan_display;
create policy plan_display_owner_insert on public.plan_display for insert to authenticated with check (public.is_owner());
drop policy if exists plan_display_owner_update on public.plan_display;
create policy plan_display_owner_update on public.plan_display for update to authenticated using (public.is_owner()) with check (public.is_owner());
drop policy if exists plan_display_owner_delete on public.plan_display;
create policy plan_display_owner_delete on public.plan_display for delete to authenticated using (public.is_owner());
drop trigger if exists plan_display_set_updated_at on public.plan_display;
create trigger plan_display_set_updated_at before update on public.plan_display for each row execute function public.set_updated_at();

do $$
declare
  t text;
begin
  foreach t in array array['pricing_page_config', 'plan_display'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_audit', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.audit_row_change()', t || '_audit', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------- scheduled subscription upkeep
-- A cancelled subscription keeps its plan until the paid period ends, then becomes 'expired'.
create or replace function public.expire_subscriptions(p_as_of timestamptz default null)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := public._effective_now(p_as_of);
  v_n integer;
begin
  update public.user_subscriptions
     set status = 'expired'
   where status = 'cancelled' and current_period_end is not null and current_period_end <= v_now;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Everything the scheduler should run: free-credit claims, credit expiry, subscription expiry.
create or replace function public.run_maintenance(p_as_of timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_credits jsonb := public.run_credit_maintenance(p_as_of);
  v_subs integer := public.expire_subscriptions(p_as_of);
begin
  return v_credits || jsonb_build_object('subscriptions_expired', v_subs);
end;
$$;

do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = any (array['expire_subscriptions', 'run_maintenance'])
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end;
$$;
