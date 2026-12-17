-- GeniCRM 0003: credit ledger (wallets, grants, append-only transactions, reservations, AI usage), action costs,
-- free-plan grant settings, and the secured SQL functions that move credits. Idempotent and non-destructive. Requires 0002.
--
-- Model
--   credit_wallets       one row per user: cached balance (sum of unexpired grant remainders) and credits reserved in flight
--   credit_grants        each grant of credits with source, amount, remaining, granted_at, expires_at
--   credit_transactions  append-only ledger of every balance change (grant / consume / refund / expire), idempotency_key unique
--   credit_reservations  credits held while an AI operation runs: reserve -> commit (success) or release (failure / cancel)
--   ai_usage_records     one row per finished AI operation
-- All time decisions use the database clock (now()). The optional p_as_of argument exists for controlled time tests and
-- is honoured ONLY for the service role, an owner or a direct database session.

-- ---------------------------------------------------------------- tables
create table if not exists public.credit_wallets (
  user_id uuid primary key references auth.users (id) on delete cascade,
  balance integer not null default 0 check (balance >= 0),
  reserved integer not null default 0 check (reserved >= 0),
  lifetime_granted bigint not null default 0,
  lifetime_consumed bigint not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.credit_wallets enable row level security;
revoke insert, update, delete on public.credit_wallets from anon, authenticated;
drop policy if exists credit_wallets_select_own on public.credit_wallets;
create policy credit_wallets_select_own on public.credit_wallets for select to authenticated using (user_id = auth.uid() or public.is_owner());

create table if not exists public.credit_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source text not null check (source in ('free_signup', 'free_recurring', 'subscription', 'purchase', 'admin', 'refund', 'promo')),
  amount integer not null check (amount >= 0),
  remaining integer not null check (remaining >= 0 and remaining <= amount),
  granted_at timestamptz not null default now(),
  expires_at timestamptz,
  idempotency_key text not null unique,
  subscription_id uuid references public.user_subscriptions (id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists credit_grants_user_spend_idx on public.credit_grants (user_id, expires_at nulls last, granted_at) where remaining > 0;
alter table public.credit_grants enable row level security;
revoke insert, update, delete on public.credit_grants from anon, authenticated;
drop policy if exists credit_grants_select_own on public.credit_grants;
create policy credit_grants_select_own on public.credit_grants for select to authenticated using (user_id = auth.uid() or public.is_owner());

create table if not exists public.credit_reservations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  action_key text not null,
  feature_key text,
  amount integer not null check (amount >= 0),
  status text not null default 'reserved' check (status in ('reserved', 'committed', 'released')),
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  resolved_at timestamptz,
  unique (user_id, idempotency_key)
);
create index if not exists credit_reservations_user_status_idx on public.credit_reservations (user_id, status, created_at desc);
alter table public.credit_reservations enable row level security;
revoke insert, update, delete on public.credit_reservations from anon, authenticated;
drop policy if exists credit_reservations_select_own on public.credit_reservations;
create policy credit_reservations_select_own on public.credit_reservations for select to authenticated using (user_id = auth.uid() or public.is_owner());

create table if not exists public.credit_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  type text not null check (type in ('grant', 'consume', 'refund', 'expire', 'adjust')),
  amount integer not null,                       -- signed balance delta
  balance_after integer not null check (balance_after >= 0),
  source text,
  reason text,
  idempotency_key text not null unique,
  grant_id uuid references public.credit_grants (id) on delete set null,
  reservation_id uuid references public.credit_reservations (id) on delete set null,
  allocations jsonb,                             -- for consume: [{grant_id, amount}]
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists credit_transactions_user_idx on public.credit_transactions (user_id, created_at desc);
alter table public.credit_transactions enable row level security;
revoke insert, update, delete on public.credit_transactions from anon, authenticated;
drop policy if exists credit_transactions_select_own on public.credit_transactions;
create policy credit_transactions_select_own on public.credit_transactions for select to authenticated using (user_id = auth.uid() or public.is_owner());

-- The ledger is append-only. A cascading delete of the user (account deletion) is the only way a row can go away.
create or replace function public.ledger_block_mutation()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;
  raise exception '% is append-only', tg_table_name using errcode = '42501';
end;
$$;
drop trigger if exists credit_transactions_append_only on public.credit_transactions;
create trigger credit_transactions_append_only before update or delete on public.credit_transactions
  for each row execute function public.ledger_block_mutation();

create table if not exists public.ai_usage_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  action_key text not null,
  feature_key text,
  status text not null check (status in ('succeeded', 'failed', 'cancelled')),
  credits_charged integer not null default 0 check (credits_charged >= 0),
  reservation_id uuid references public.credit_reservations (id) on delete set null,
  model text,
  input_tokens integer,
  output_tokens integer,
  latency_ms integer,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists ai_usage_records_user_idx on public.ai_usage_records (user_id, created_at desc);
alter table public.ai_usage_records enable row level security;
revoke insert, update, delete on public.ai_usage_records from anon, authenticated;
drop policy if exists ai_usage_records_select_own on public.ai_usage_records;
create policy ai_usage_records_select_own on public.ai_usage_records for select to authenticated using (user_id = auth.uid() or public.is_owner());

-- ---------------------------------------------------------------- owner-editable credit configuration
create table if not exists public.ai_action_costs (
  action_key text primary key check (action_key ~ '^[a-z][a-z0-9_]{1,48}$'),
  label text not null,
  description text not null default '',
  feature_key text references public.feature_registry (key) on update cascade on delete set null,
  credits integer not null default 1 check (credits >= 0 and credits <= 100000),
  is_active boolean not null default true,
  updated_at timestamptz not null default now()
);
alter table public.ai_action_costs enable row level security;
drop policy if exists ai_action_costs_select on public.ai_action_costs;
create policy ai_action_costs_select on public.ai_action_costs for select to authenticated using (true);
drop policy if exists ai_action_costs_owner_insert on public.ai_action_costs;
create policy ai_action_costs_owner_insert on public.ai_action_costs for insert to authenticated with check (public.is_owner());
drop policy if exists ai_action_costs_owner_update on public.ai_action_costs;
create policy ai_action_costs_owner_update on public.ai_action_costs for update to authenticated using (public.is_owner()) with check (public.is_owner());
revoke delete on public.ai_action_costs from anon, authenticated;
drop trigger if exists ai_action_costs_set_updated_at on public.ai_action_costs;
create trigger ai_action_costs_set_updated_at before update on public.ai_action_costs for each row execute function public.set_updated_at();

-- Free Forever plan: `credits_per_grant` every `interval_hours` for `duration_days` from registration (defaults: 5 / 24h / 3 days
-- = grants at signup, +24h, +48h; 15 in total), then nothing more. A single row.
create table if not exists public.free_credit_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default true,
  recurring_enabled boolean not null default true,
  credits_per_grant integer not null default 5 check (credits_per_grant between 0 and 100000),
  interval_hours integer not null default 24 check (interval_hours between 1 and 8760),
  duration_days integer not null default 3 check (duration_days between 0 and 365),
  expire_unused boolean not null default false,
  expiry_hours integer not null default 72 check (expiry_hours between 1 and 87600),
  updated_at timestamptz not null default now()
);
alter table public.free_credit_settings enable row level security;
drop policy if exists free_credit_settings_select on public.free_credit_settings;
create policy free_credit_settings_select on public.free_credit_settings for select to authenticated using (true);
drop policy if exists free_credit_settings_owner_insert on public.free_credit_settings;
create policy free_credit_settings_owner_insert on public.free_credit_settings for insert to authenticated with check (public.is_owner());
drop policy if exists free_credit_settings_owner_update on public.free_credit_settings;
create policy free_credit_settings_owner_update on public.free_credit_settings for update to authenticated using (public.is_owner()) with check (public.is_owner());
revoke delete on public.free_credit_settings from anon, authenticated;
drop trigger if exists free_credit_settings_set_updated_at on public.free_credit_settings;
create trigger free_credit_settings_set_updated_at before update on public.free_credit_settings for each row execute function public.set_updated_at();
insert into public.free_credit_settings (id) values (true) on conflict (id) do nothing;

do $$
declare
  t text;
begin
  foreach t in array array['ai_action_costs', 'free_credit_settings'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_audit', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.audit_row_change()', t || '_audit', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------- internal helpers
create or replace function public._effective_now(p_as_of timestamptz)
returns timestamptz
language plpgsql
stable
as $$
begin
  if p_as_of is null then
    return now();
  end if;
  if not public.is_privileged() then
    raise exception 'as_of is restricted to the owner and the service role' using errcode = '42501';
  end if;
  return p_as_of;
end;
$$;

create or replace function public._lock_wallet(p_user uuid)
returns public.credit_wallets
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  w public.credit_wallets;
begin
  insert into public.credit_wallets (user_id) values (p_user) on conflict (user_id) do nothing;
  select * into w from public.credit_wallets where user_id = p_user for update;
  return w;
end;
$$;

-- ---------------------------------------------------------------- grant / refund
create or replace function public.grant_credits(
  p_user uuid,
  p_amount integer,
  p_source text,
  p_reason text,
  p_idempotency_key text,
  p_expires_at timestamptz default null,
  p_granted_at timestamptz default null,
  p_metadata jsonb default '{}'::jsonb,
  p_tx_type text default 'grant',
  p_subscription_id uuid default null,
  p_as_of timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := public._effective_now(p_as_of);
  v_granted_at timestamptz := coalesce(p_granted_at, v_now);
  v_gid uuid;
  v_remaining integer;
  v_bal integer;
begin
  if p_amount is null or p_amount < 0 then
    raise exception 'amount must be zero or positive';
  end if;
  if p_idempotency_key is null or length(p_idempotency_key) < 4 then
    raise exception 'an idempotency key is required';
  end if;
  if p_tx_type not in ('grant', 'refund') then
    raise exception 'unsupported transaction type %', p_tx_type;
  end if;

  perform public._lock_wallet(p_user);

  -- already-expired grants are recorded but add no spendable balance
  v_remaining := case when p_expires_at is not null and p_expires_at <= v_now then 0 else p_amount end;

  insert into public.credit_grants (user_id, source, amount, remaining, granted_at, expires_at, idempotency_key, subscription_id, metadata)
  values (p_user, p_source, p_amount, v_remaining, v_granted_at, p_expires_at, p_idempotency_key, p_subscription_id, coalesce(p_metadata, '{}'::jsonb))
  on conflict (idempotency_key) do nothing
  returning id into v_gid;

  if v_gid is null then
    select balance into v_bal from public.credit_wallets where user_id = p_user;
    return jsonb_build_object('ok', true, 'granted', false, 'duplicate', true, 'balance', v_bal);
  end if;

  update public.credit_wallets
     set balance = balance + v_remaining, lifetime_granted = lifetime_granted + p_amount, updated_at = now()
   where user_id = p_user
  returning balance into v_bal;

  insert into public.credit_transactions (user_id, type, amount, balance_after, source, reason, idempotency_key, grant_id, metadata)
  values (p_user, p_tx_type, v_remaining, v_bal, p_source, p_reason, 'grant:' || p_idempotency_key, v_gid, coalesce(p_metadata, '{}'::jsonb));

  return jsonb_build_object('ok', true, 'granted', true, 'duplicate', false, 'grant_id', v_gid, 'amount', v_remaining, 'balance', v_bal);
end;
$$;

create or replace function public.refund_credits(
  p_user uuid,
  p_amount integer,
  p_reason text,
  p_idempotency_key text,
  p_expires_at timestamptz default null,
  p_as_of timestamptz default null
)
returns jsonb
language sql
security definer
set search_path = public, pg_temp
as $$
  select public.grant_credits(p_user, p_amount, 'refund', p_reason, p_idempotency_key, p_expires_at, null, '{}'::jsonb, 'refund', null, p_as_of);
$$;

-- ---------------------------------------------------------------- expiry
create or replace function public.expire_credits(p_user uuid default null, p_as_of timestamptz default null)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := public._effective_now(p_as_of);
  v_total integer := 0;
  u record;
  g record;
  v_bal integer;
begin
  if p_user is null then
    for u in select distinct user_id from public.credit_grants where remaining > 0 and expires_at is not null and expires_at <= v_now loop
      v_total := v_total + public.expire_credits(u.user_id, p_as_of);
    end loop;
    return v_total;
  end if;

  perform public._lock_wallet(p_user);
  for g in
    select id, remaining from public.credit_grants
     where user_id = p_user and remaining > 0 and expires_at is not null and expires_at <= v_now
     order by expires_at, id
     for update
  loop
    update public.credit_grants set remaining = 0 where id = g.id;
    update public.credit_wallets set balance = balance - g.remaining, updated_at = now() where user_id = p_user returning balance into v_bal;
    insert into public.credit_transactions (user_id, type, amount, balance_after, source, reason, idempotency_key, grant_id)
    values (p_user, 'expire', -g.remaining, v_bal, 'expiry', 'Credits expired', 'expire:' || g.id, g.id)
    on conflict (idempotency_key) do nothing;
    v_total := v_total + g.remaining;
  end loop;
  return v_total;
end;
$$;

-- ---------------------------------------------------------------- free credits
-- Issues every free grant that is due and not yet issued. Safe to call any number of times, from any number of
-- concurrent requests: each scheduled grant has a deterministic idempotency key ("free:<user>:<n>").
create or replace function public.claim_free_credits(p_user uuid, p_as_of timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := public._effective_now(p_as_of);
  cfg public.free_credit_settings;
  v_reg timestamptz;
  v_count integer;
  k integer;
  v_at timestamptz;
  v_res jsonb;
  v_issued integer := 0;
  v_credits integer := 0;
begin
  select * into cfg from public.free_credit_settings where id;
  if not found or not cfg.enabled or cfg.credits_per_grant = 0 then
    return jsonb_build_object('ok', true, 'issued', 0, 'credits', 0);
  end if;
  select created_at into v_reg from auth.users where id = p_user;
  if v_reg is null then
    return jsonb_build_object('ok', false, 'code', 'unknown_user');
  end if;

  v_count := case when cfg.recurring_enabled then ceil((cfg.duration_days * 24.0) / cfg.interval_hours)::integer else case when cfg.duration_days > 0 then 1 else 0 end end;

  for k in 0 .. v_count - 1 loop
    v_at := v_reg + make_interval(hours => k * cfg.interval_hours);
    exit when v_at > v_now;
    v_res := public.grant_credits(
      p_user, cfg.credits_per_grant,
      case when k = 0 then 'free_signup' else 'free_recurring' end,
      case when k = 0 then 'Free Forever welcome credits' else 'Free Forever daily credits' end,
      'free:' || p_user || ':' || k,
      case when cfg.expire_unused then v_at + make_interval(hours => cfg.expiry_hours) end,
      v_at, jsonb_build_object('index', k), 'grant', null, p_as_of
    );
    if (v_res ->> 'granted')::boolean then
      v_issued := v_issued + 1;
      v_credits := v_credits + cfg.credits_per_grant;
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'issued', v_issued, 'credits', v_credits);
end;
$$;

-- ---------------------------------------------------------------- reserve / commit / release
create or replace function public.reserve_credits(
  p_user uuid,
  p_action_key text,
  p_idempotency_key text,
  p_amount integer default null,
  p_daily_limit integer default null,
  p_feature_daily_limit integer default null,
  p_ttl_minutes integer default 15,
  p_as_of timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := public._effective_now(p_as_of);
  w public.credit_wallets;
  r public.credit_reservations;
  v_cost integer;
  v_feature text;
  v_stale integer;
  v_day timestamptz := date_trunc('day', v_now at time zone 'utc') at time zone 'utc';
  v_used_today integer;
  v_feature_today integer;
begin
  if p_idempotency_key is null or length(p_idempotency_key) < 4 then
    raise exception 'an idempotency key is required';
  end if;

  perform public._lock_wallet(p_user);

  select * into r from public.credit_reservations where user_id = p_user and idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('ok', true, 'duplicate', true, 'reservation_id', r.id, 'amount', r.amount, 'status', r.status, 'created_at', r.created_at);
  end if;

  perform public.expire_credits(p_user, p_as_of);

  -- reservations left hanging (a crashed request) stop holding credits after their TTL
  with s as (
    update public.credit_reservations set status = 'released', resolved_at = v_now
     where user_id = p_user and status = 'reserved' and expires_at <= v_now
    returning amount
  )
  select coalesce(sum(amount), 0) into v_stale from s;
  if v_stale > 0 then
    update public.credit_wallets set reserved = greatest(reserved - v_stale, 0), updated_at = now() where user_id = p_user;
  end if;

  select c.credits, c.feature_key into v_cost, v_feature from public.ai_action_costs c where c.action_key = p_action_key and c.is_active;
  if p_amount is not null then
    if p_amount < 0 then raise exception 'amount must be zero or positive'; end if;
    v_cost := p_amount;
  elsif v_cost is null then
    return jsonb_build_object('ok', false, 'code', 'unknown_action', 'action', p_action_key);
  end if;

  -- daily operation caps, counted under the wallet lock so concurrent requests cannot slip past them
  if p_daily_limit is not null then
    select count(*) into v_used_today from public.credit_reservations where user_id = p_user and created_at >= v_day and status in ('reserved', 'committed');
    if v_used_today >= p_daily_limit then
      return jsonb_build_object('ok', false, 'code', 'daily_limit_reached', 'limit', p_daily_limit, 'used', v_used_today);
    end if;
  end if;
  if p_feature_daily_limit is not null and v_feature is not null then
    select count(*) into v_feature_today from public.credit_reservations where user_id = p_user and feature_key = v_feature and created_at >= v_day and status in ('reserved', 'committed');
    if v_feature_today >= p_feature_daily_limit then
      return jsonb_build_object('ok', false, 'code', 'feature_daily_limit_reached', 'limit', p_feature_daily_limit, 'used', v_feature_today, 'feature', v_feature);
    end if;
  end if;

  select * into w from public.credit_wallets where user_id = p_user;
  if v_cost > w.balance - w.reserved then
    return jsonb_build_object('ok', false, 'code', 'insufficient_credits', 'available', w.balance - w.reserved, 'required', v_cost);
  end if;

  insert into public.credit_reservations (user_id, action_key, feature_key, amount, idempotency_key, expires_at)
  values (p_user, p_action_key, v_feature, v_cost, p_idempotency_key, v_now + make_interval(mins => greatest(p_ttl_minutes, 1)))
  returning * into r;
  update public.credit_wallets set reserved = reserved + v_cost, updated_at = now() where user_id = p_user;

  return jsonb_build_object('ok', true, 'duplicate', false, 'reservation_id', r.id, 'amount', v_cost, 'status', 'reserved');
end;
$$;

create or replace function public.commit_credits(
  p_user uuid,
  p_reservation_id uuid,
  p_usage jsonb default '{}'::jsonb,
  p_as_of timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := public._effective_now(p_as_of);
  r public.credit_reservations;
  g record;
  v_left integer;
  v_take integer;
  v_charged integer;
  v_alloc jsonb := '[]'::jsonb;
  v_bal integer;
begin
  perform public._lock_wallet(p_user);
  select * into r from public.credit_reservations where id = p_reservation_id and user_id = p_user for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'unknown_reservation');
  end if;
  if r.status = 'committed' then
    return jsonb_build_object('ok', true, 'duplicate', true, 'status', 'committed');
  end if;
  if r.status = 'released' then
    return jsonb_build_object('ok', false, 'code', 'reservation_released');
  end if;

  v_left := r.amount;
  -- soonest-expiring grants are spent first; grants that never expire are spent last
  for g in
    select id, remaining from public.credit_grants
     where user_id = p_user and remaining > 0 and (expires_at is null or expires_at > v_now)
     order by expires_at nulls last, granted_at, id
     for update
  loop
    exit when v_left <= 0;
    v_take := least(g.remaining, v_left);
    update public.credit_grants set remaining = remaining - v_take where id = g.id;
    v_alloc := v_alloc || jsonb_build_object('grant_id', g.id, 'amount', v_take);
    v_left := v_left - v_take;
  end loop;
  v_charged := r.amount - v_left;

  update public.credit_wallets
     set balance = balance - v_charged,
         reserved = greatest(reserved - r.amount, 0),
         lifetime_consumed = lifetime_consumed + v_charged,
         updated_at = now()
   where user_id = p_user
  returning balance into v_bal;

  insert into public.credit_transactions (user_id, type, amount, balance_after, source, reason, idempotency_key, reservation_id, allocations, metadata)
  values (p_user, 'consume', -v_charged, v_bal, 'ai', r.action_key, 'consume:' || r.id, r.id, v_alloc, jsonb_build_object('reserved', r.amount, 'shortfall', v_left));

  update public.credit_reservations set status = 'committed', resolved_at = v_now where id = r.id;

  insert into public.ai_usage_records (user_id, action_key, feature_key, status, credits_charged, reservation_id, model, input_tokens, output_tokens, latency_ms, metadata)
  values (
    p_user, r.action_key, r.feature_key, 'succeeded', v_charged, r.id,
    p_usage ->> 'model', nullif(p_usage ->> 'input_tokens', '')::integer, nullif(p_usage ->> 'output_tokens', '')::integer, nullif(p_usage ->> 'latency_ms', '')::integer,
    coalesce(p_usage -> 'metadata', '{}'::jsonb)
  );

  return jsonb_build_object('ok', true, 'duplicate', false, 'status', 'committed', 'charged', v_charged, 'balance', v_bal);
end;
$$;

create or replace function public.release_credits(
  p_user uuid,
  p_reservation_id uuid,
  p_outcome text default 'failed',
  p_usage jsonb default '{}'::jsonb,
  p_as_of timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := public._effective_now(p_as_of);
  r public.credit_reservations;
begin
  if p_outcome not in ('failed', 'cancelled') then
    raise exception 'outcome must be failed or cancelled';
  end if;
  perform public._lock_wallet(p_user);
  select * into r from public.credit_reservations where id = p_reservation_id and user_id = p_user for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'unknown_reservation');
  end if;
  if r.status = 'released' then
    return jsonb_build_object('ok', true, 'duplicate', true, 'status', 'released');
  end if;
  if r.status = 'committed' then
    return jsonb_build_object('ok', false, 'code', 'already_committed');
  end if;

  update public.credit_wallets set reserved = greatest(reserved - r.amount, 0), updated_at = now() where user_id = p_user;
  update public.credit_reservations set status = 'released', resolved_at = v_now where id = r.id;
  -- nothing is charged for a failed or cancelled operation
  insert into public.ai_usage_records (user_id, action_key, feature_key, status, credits_charged, reservation_id, model, latency_ms, metadata)
  values (p_user, r.action_key, r.feature_key, p_outcome, 0, r.id, p_usage ->> 'model', nullif(p_usage ->> 'latency_ms', '')::integer, coalesce(p_usage -> 'metadata', '{}'::jsonb));

  return jsonb_build_object('ok', true, 'duplicate', false, 'status', 'released');
end;
$$;

-- ---------------------------------------------------------------- reads + scheduled maintenance
create or replace function public.get_wallet(p_user uuid, p_as_of timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := public._effective_now(p_as_of);
  w public.credit_wallets;
  v_upcoming jsonb;
begin
  w := public._lock_wallet(p_user);
  select * into w from public.credit_wallets where user_id = p_user;
  select coalesce(jsonb_agg(jsonb_build_object('expires_at', expires_at, 'amount', remaining) order by expires_at), '[]'::jsonb)
    into v_upcoming
    from (
      select expires_at, remaining from public.credit_grants
       where user_id = p_user and remaining > 0 and expires_at is not null and expires_at > v_now
       order by expires_at limit 5
    ) q;
  return jsonb_build_object(
    'balance', w.balance, 'reserved', w.reserved, 'available', greatest(w.balance - w.reserved, 0),
    'lifetime_granted', w.lifetime_granted, 'lifetime_consumed', w.lifetime_consumed,
    'upcoming_expirations', v_upcoming
  );
end;
$$;

-- Scheduled path (pg_cron, see docs/SETUP.md): claims due free grants for users still inside the free window, then expires credits.
create or replace function public.run_credit_maintenance(p_as_of timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := public._effective_now(p_as_of);
  cfg public.free_credit_settings;
  u record;
  v_claimed integer := 0;
  v_expired integer;
begin
  select * into cfg from public.free_credit_settings where id;
  if found and cfg.enabled then
    for u in select id from auth.users where created_at + make_interval(days => cfg.duration_days) >= v_now - interval '1 day' loop
      perform public.claim_free_credits(u.id, p_as_of);
      v_claimed := v_claimed + 1;
    end loop;
  end if;
  v_expired := public.expire_credits(null, p_as_of);
  return jsonb_build_object('users_checked', v_claimed, 'credits_expired', v_expired);
end;
$$;

-- ---------------------------------------------------------------- privileges: only the server (service role) moves credits
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = any (array['grant_credits', 'refund_credits', 'expire_credits', 'claim_free_credits', 'reserve_credits', 'commit_credits', 'release_credits', 'get_wallet', 'run_credit_maintenance', '_lock_wallet'])
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end;
$$;
