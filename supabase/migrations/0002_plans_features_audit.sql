-- GeniCRM 0002: owner audit log, plans, feature registry, plan features, plan limits, subscriptions.
-- Idempotent and non-destructive. Requires 0001.

-- ---------------------------------------------------------------- audit log (append-only)
create table if not exists public.owner_audit_logs (
  id bigint generated always as identity primary key,
  actor_id uuid,
  actor_email text,
  action text not null check (action in ('insert', 'update', 'delete', 'publish', 'custom')),
  entity text not null,
  entity_id text,
  previous_value jsonb,
  new_value jsonb,
  created_at timestamptz not null default now()
);
create index if not exists owner_audit_logs_created_idx on public.owner_audit_logs (created_at desc);
create index if not exists owner_audit_logs_entity_idx on public.owner_audit_logs (entity, created_at desc);
alter table public.owner_audit_logs enable row level security;
revoke insert, update, delete on public.owner_audit_logs from anon, authenticated;

drop policy if exists owner_audit_logs_owner_select on public.owner_audit_logs;
create policy owner_audit_logs_owner_select on public.owner_audit_logs
  for select to authenticated
  using (public.is_owner());

-- Append-only: nobody (not even the service role) can rewrite history through normal statements.
create or replace function public.audit_block_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'owner_audit_logs is append-only';
end;
$$;
drop trigger if exists owner_audit_logs_no_update on public.owner_audit_logs;
create trigger owner_audit_logs_no_update before update or delete on public.owner_audit_logs
  for each row execute function public.audit_block_mutation();

-- One trigger function audits every owner-editable configuration table. The actor is the signed-in owner (owner writes
-- are made with the owner's own session, so auth.uid() is real). The audited tables hold configuration only, never secrets.
create or replace function public.audit_row_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  v_row jsonb := coalesce(v_new, v_old);
  v_id text;
  v_email text;
begin
  if tg_op = 'UPDATE' and (v_old - 'updated_at') = (v_new - 'updated_at') then
    return new;
  end if;
  v_id := coalesce(
    v_row ->> 'id',
    v_row ->> 'key',
    v_row ->> 'action_key',
    concat_ws(':', v_row ->> 'plan_id', v_row ->> 'feature_key', v_row ->> 'limit_key', v_row ->> 'user_id', v_row ->> 'role')
  );
  select email into v_email from auth.users where id = auth.uid();
  insert into public.owner_audit_logs (actor_id, actor_email, action, entity, entity_id, previous_value, new_value)
  values (auth.uid(), v_email, lower(tg_op), tg_table_name, nullif(v_id, ''), v_old, v_new);
  return coalesce(new, old);
end;
$$;

-- ---------------------------------------------------------------- plans
create table if not exists public.plans (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9_-]{1,39}$'),
  display_name text not null check (length(display_name) between 1 and 80),
  description text not null default '',
  is_active boolean not null default true,
  is_free boolean not null default false,
  is_enterprise boolean not null default false,
  show_on_pricing boolean not null default true,
  subscribable boolean not null default true,
  -- prices are integer minor units (cents); null means "custom / contact us"
  monthly_price_cents integer check (monthly_price_cents is null or monthly_price_cents >= 0),
  annual_price_cents integer check (annual_price_cents is null or annual_price_cents >= 0),
  currency text not null default 'usd' check (currency ~ '^[a-z]{3}$'),
  -- credits granted per paid month: 0 (none / custom) or 100..10000 in steps of 100
  monthly_credits integer not null default 0 check (monthly_credits = 0 or (monthly_credits between 100 and 10000 and monthly_credits % 100 = 0)),
  credits_roll_over boolean not null default false,
  storage_bytes bigint not null default 1073741824 check (storage_bytes >= 0),
  provider_plan_id_monthly text,
  provider_plan_id_yearly text,
  enterprise_info text not null default '',
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists plans_single_free_idx on public.plans (is_free) where is_free;
create unique index if not exists plans_provider_monthly_idx on public.plans (provider_plan_id_monthly) where provider_plan_id_monthly is not null;
create unique index if not exists plans_provider_yearly_idx on public.plans (provider_plan_id_yearly) where provider_plan_id_yearly is not null;
alter table public.plans enable row level security;
drop trigger if exists plans_set_updated_at on public.plans;
create trigger plans_set_updated_at before update on public.plans for each row execute function public.set_updated_at();

drop policy if exists plans_select on public.plans;
create policy plans_select on public.plans for select to authenticated using (is_active or public.is_owner());
drop policy if exists plans_owner_insert on public.plans;
create policy plans_owner_insert on public.plans for insert to authenticated with check (public.is_owner());
drop policy if exists plans_owner_update on public.plans;
create policy plans_owner_update on public.plans for update to authenticated using (public.is_owner()) with check (public.is_owner());
revoke delete on public.plans from anon, authenticated;

-- ---------------------------------------------------------------- feature registry + matrix
create table if not exists public.feature_registry (
  key text primary key check (key ~ '^[a-z][a-z0-9_]{1,48}$'),
  label text not null,
  description text not null default '',
  category text not null default 'general',
  supports_limit boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
alter table public.feature_registry enable row level security;
drop policy if exists feature_registry_select on public.feature_registry;
create policy feature_registry_select on public.feature_registry for select to authenticated using (true);
drop policy if exists feature_registry_owner_insert on public.feature_registry;
create policy feature_registry_owner_insert on public.feature_registry for insert to authenticated with check (public.is_owner());
drop policy if exists feature_registry_owner_update on public.feature_registry;
create policy feature_registry_owner_update on public.feature_registry for update to authenticated using (public.is_owner()) with check (public.is_owner());
revoke delete on public.feature_registry from anon, authenticated;

create table if not exists public.plan_features (
  plan_id uuid not null references public.plans (id) on delete cascade,
  feature_key text not null references public.feature_registry (key) on delete cascade,
  -- free: included · premium: included as a paid-tier feature · disabled: not available · limited: available up to limit_value per day
  mode text not null default 'free' check (mode in ('free', 'premium', 'disabled', 'limited')),
  limit_value bigint check (limit_value is null or limit_value >= 0),
  updated_at timestamptz not null default now(),
  primary key (plan_id, feature_key)
);
alter table public.plan_features enable row level security;
drop policy if exists plan_features_select on public.plan_features;
create policy plan_features_select on public.plan_features for select to authenticated using (true);
drop policy if exists plan_features_owner_insert on public.plan_features;
create policy plan_features_owner_insert on public.plan_features for insert to authenticated with check (public.is_owner());
drop policy if exists plan_features_owner_update on public.plan_features;
create policy plan_features_owner_update on public.plan_features for update to authenticated using (public.is_owner()) with check (public.is_owner());
drop policy if exists plan_features_owner_delete on public.plan_features;
create policy plan_features_owner_delete on public.plan_features for delete to authenticated using (public.is_owner());
drop trigger if exists plan_features_set_updated_at on public.plan_features;
create trigger plan_features_set_updated_at before update on public.plan_features for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- per-plan limits (null value = unlimited)
create table if not exists public.plan_limits (
  plan_id uuid not null references public.plans (id) on delete cascade,
  limit_key text not null check (limit_key ~ '^[a-z][a-z0-9_]{1,48}$'),
  value bigint check (value is null or value >= 0),
  updated_at timestamptz not null default now(),
  primary key (plan_id, limit_key)
);
alter table public.plan_limits enable row level security;
drop policy if exists plan_limits_select on public.plan_limits;
create policy plan_limits_select on public.plan_limits for select to authenticated using (true);
drop policy if exists plan_limits_owner_insert on public.plan_limits;
create policy plan_limits_owner_insert on public.plan_limits for insert to authenticated with check (public.is_owner());
drop policy if exists plan_limits_owner_update on public.plan_limits;
create policy plan_limits_owner_update on public.plan_limits for update to authenticated using (public.is_owner()) with check (public.is_owner());
drop policy if exists plan_limits_owner_delete on public.plan_limits;
create policy plan_limits_owner_delete on public.plan_limits for delete to authenticated using (public.is_owner());
drop trigger if exists plan_limits_set_updated_at on public.plan_limits;
create trigger plan_limits_set_updated_at before update on public.plan_limits for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- subscriptions
create table if not exists public.user_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  plan_id uuid not null references public.plans (id),
  billing_interval text not null default 'monthly' check (billing_interval in ('monthly', 'yearly')),
  status text not null default 'pending' check (status in ('pending', 'active', 'trialing', 'past_due', 'payment_failed', 'cancelled', 'expired')),
  provider text,
  provider_customer_id text,
  provider_subscription_id text,
  provider_plan_id text,
  checkout_ref text unique,
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists user_subscriptions_user_idx on public.user_subscriptions (user_id, created_at desc);
create unique index if not exists user_subscriptions_provider_sub_idx on public.user_subscriptions (provider, provider_subscription_id) where provider_subscription_id is not null;
-- at most one entitled subscription per user (a pending checkout never blocks anything)
create unique index if not exists user_subscriptions_one_live_idx on public.user_subscriptions (user_id) where status in ('active', 'trialing', 'past_due', 'payment_failed');
alter table public.user_subscriptions enable row level security;
revoke insert, update, delete on public.user_subscriptions from anon, authenticated;
drop trigger if exists user_subscriptions_set_updated_at on public.user_subscriptions;
create trigger user_subscriptions_set_updated_at before update on public.user_subscriptions for each row execute function public.set_updated_at();
-- Users can read their own subscription; only the server (service role) writes, and only from a verified payment event.
drop policy if exists user_subscriptions_select_own on public.user_subscriptions;
create policy user_subscriptions_select_own on public.user_subscriptions for select to authenticated using (user_id = auth.uid() or public.is_owner());

-- The plan that entitles a user right now: a live subscription (including a cancelled one until its period ends),
-- otherwise the free plan. past_due keeps access (grace); payment_failed, expired and pending do not.
create or replace function public.effective_plan_id(p_user uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (
      select s.plan_id
      from public.user_subscriptions s
      join public.plans p on p.id = s.plan_id
      where s.user_id = p_user
        and (
          s.status in ('active', 'trialing', 'past_due')
          or (s.status = 'cancelled' and s.current_period_end is not null and s.current_period_end > now())
        )
      order by s.created_at desc
      limit 1
    ),
    (select id from public.plans where is_free limit 1)
  );
$$;

-- ---------------------------------------------------------------- audit triggers on every owner-editable table
do $$
declare
  t text;
begin
  foreach t in array array['plans', 'feature_registry', 'plan_features', 'plan_limits', 'user_roles'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_audit', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.audit_row_change()', t || '_audit', t);
  end loop;
end;
$$;
