-- GeniCRM 0350: Genius Action Engine, structured conversation memory and event-driven automation.
-- Additive, idempotent and non-destructive. Requires 0001 (set_updated_at), 0006 (geni_conversations) and 0300 (ai_summaries).
--
-- Tenancy follows 0300: tenant_id is the VERIFIED Supabase user id of the workspace owner (derived server-side from the access
-- token, never from request input); user_id is the person inside that tenant. Every table is written ONLY by the server with
-- the service-role key, which scopes every query to the verified tenant. Clients may read their own tenant's rows; they never
-- insert, update or delete. conversation_id is text so Geni (uuid) and Studio (client ids) conversations share the tables.
--
-- Guarantees enforced here, not only in application code:
--  * one pending action per (tenant, idempotency key); one execution per idempotency key (double "yes" cannot run twice);
--  * pending-action status changes only along the state machine (trigger), and terminal states never change again;
--  * the approved plan hash, operation, targets and parameters of a pending action can never be edited after creation;
--  * one domain event per event id, emitted together with its outbox row in one transaction (genius_emit_event);
--  * one workflow execution per (workflow, event) idempotency key; chat events unique per (run, seq).

-- ---------------------------------------------------------------- pending actions (durable, approval-bound)
create table if not exists public.genius_pending_actions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references auth.users (id) on delete cascade,
  user_id uuid not null,
  conversation_id text not null check (length(conversation_id) between 1 and 120),
  operation_id text not null check (operation_id ~ '^[a-z_]+\.[a-z_]+$'),
  target_ids text[] not null default '{}',
  validated_params jsonb not null default '{}'::jsonb,
  canonical_plan_hash text not null check (canonical_plan_hash ~ '^[0-9a-f]{64}$'),
  preconditions jsonb not null default '{}'::jsonb,
  risk text not null check (risk in ('R1', 'R2', 'R3', 'R4')),
  status text not null default 'awaiting_approval' check (status in ('draft', 'awaiting_approval', 'approved', 'executing', 'verified', 'rejected', 'expired', 'superseded', 'failed', 'partially_applied', 'cancelled')),
  expires_at timestamptz not null,
  idempotency_key text not null check (length(idempotency_key) between 16 and 128),
  source_message_ids text[] not null default '{}',
  summary text not null default '' check (length(summary) <= 300),
  approval_token_hash text not null default '',
  supersedes uuid references public.genius_pending_actions (id) on delete set null,
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, idempotency_key)
);
create index if not exists genius_pending_actions_open_idx on public.genius_pending_actions (tenant_id, user_id, conversation_id, status, created_at);
alter table public.genius_pending_actions enable row level security;
revoke insert, update, delete on public.genius_pending_actions from anon, authenticated;
drop policy if exists genius_pending_actions_select_own on public.genius_pending_actions;
create policy genius_pending_actions_select_own on public.genius_pending_actions for select to authenticated using (tenant_id = auth.uid());

-- the state machine, enforced by the database: an update that is not an allowed transition is rejected
create or replace function public.genius_pending_action_transition()
returns trigger language plpgsql set search_path = public as $$
declare
  allowed text[];
begin
  if new.canonical_plan_hash is distinct from old.canonical_plan_hash or new.operation_id is distinct from old.operation_id
     or new.target_ids is distinct from old.target_ids or new.validated_params is distinct from old.validated_params
     or new.tenant_id is distinct from old.tenant_id or new.user_id is distinct from old.user_id
     or new.preconditions is distinct from old.preconditions or new.idempotency_key is distinct from old.idempotency_key then
    raise exception 'a pending action''s plan is immutable; amend it by creating a new one';
  end if;
  if new.status = old.status then
    if old.status in ('verified', 'rejected', 'expired', 'superseded', 'failed', 'partially_applied', 'cancelled') and new.result is distinct from old.result then
      raise exception 'a finished pending action cannot change';
    end if;
    return new;
  end if;
  allowed := case old.status
    when 'draft' then array['awaiting_approval', 'cancelled', 'superseded']
    when 'awaiting_approval' then array['approved', 'rejected', 'expired', 'superseded', 'cancelled']
    when 'approved' then array['executing', 'expired', 'cancelled']
    when 'executing' then array['verified', 'failed', 'partially_applied']
    else array[]::text[]
  end;
  if not (new.status = any (allowed)) then
    raise exception 'invalid pending action transition % -> %', old.status, new.status;
  end if;
  if new.status = 'approved' and old.expires_at <= now() then
    raise exception 'pending action expired';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists genius_pending_action_transition on public.genius_pending_actions;
create trigger genius_pending_action_transition before update on public.genius_pending_actions for each row execute function public.genius_pending_action_transition();

-- ---------------------------------------------------------------- approvals (who decided what, bound to which hash)
create table if not exists public.genius_action_approvals (
  id uuid primary key default gen_random_uuid(),
  action_id uuid not null references public.genius_pending_actions (id) on delete cascade,
  tenant_id uuid not null references auth.users (id) on delete cascade,
  user_id uuid not null,
  decision text not null check (decision in ('approved', 'rejected', 'superseded', 'expired')),
  plan_hash text not null check (plan_hash ~ '^[0-9a-f]{64}$'),
  via text not null check (via in ('button', 'chat', 'system')),
  created_at timestamptz not null default now()
);
create unique index if not exists genius_action_approvals_once_idx on public.genius_action_approvals (action_id) where decision = 'approved';
create index if not exists genius_action_approvals_tenant_idx on public.genius_action_approvals (tenant_id, created_at desc);
alter table public.genius_action_approvals enable row level security;
revoke insert, update, delete on public.genius_action_approvals from anon, authenticated;
drop policy if exists genius_action_approvals_select_own on public.genius_action_approvals;
create policy genius_action_approvals_select_own on public.genius_action_approvals for select to authenticated using (tenant_id = auth.uid());

-- ---------------------------------------------------------------- executions (one per idempotency key)
create table if not exists public.genius_action_executions (
  id uuid primary key default gen_random_uuid(),
  action_id uuid not null references public.genius_pending_actions (id) on delete cascade,
  tenant_id uuid not null references auth.users (id) on delete cascade,
  user_id uuid not null,
  idempotency_key text not null unique,
  status text not null check (status in ('verified', 'failed', 'partially_applied', 'cancelled')),
  report jsonb,
  created_at timestamptz not null default now()
);
create index if not exists genius_action_executions_tenant_idx on public.genius_action_executions (tenant_id, created_at desc);
alter table public.genius_action_executions enable row level security;
revoke insert, update, delete on public.genius_action_executions from anon, authenticated;
drop policy if exists genius_action_executions_select_own on public.genius_action_executions;
create policy genius_action_executions_select_own on public.genius_action_executions for select to authenticated using (tenant_id = auth.uid());

-- ---------------------------------------------------------------- change journal (before/after of every applied unit; append-only)
create table if not exists public.genius_change_journal (
  id uuid primary key default gen_random_uuid(),
  action_id uuid references public.genius_pending_actions (id) on delete set null,
  tenant_id uuid not null references auth.users (id) on delete cascade,
  user_id uuid not null,
  operation_id text not null,
  target_id text not null,
  before_value jsonb,
  after_value jsonb,
  created_at timestamptz not null default now()
);
create index if not exists genius_change_journal_target_idx on public.genius_change_journal (tenant_id, target_id, created_at desc);
alter table public.genius_change_journal enable row level security;
revoke insert, update, delete on public.genius_change_journal from anon, authenticated;
drop policy if exists genius_change_journal_select_own on public.genius_change_journal;
create policy genius_change_journal_select_own on public.genius_change_journal for select to authenticated using (tenant_id = auth.uid());

create or replace function public.genius_append_only()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception '% is append-only', tg_table_name;
end;
$$;
drop trigger if exists genius_change_journal_append_only on public.genius_change_journal;
create trigger genius_change_journal_append_only before update on public.genius_change_journal for each row execute function public.genius_append_only();

-- ---------------------------------------------------------------- rolling summaries: structured form on the existing 0300 table
alter table public.ai_summaries add column if not exists structured jsonb;
alter table public.ai_summaries add column if not exists topic_id text;

-- ---------------------------------------------------------------- discuss-only mode per Geni conversation
alter table public.geni_conversations add column if not exists discuss_only boolean not null default false;

-- ---------------------------------------------------------------- topic ledger
create table if not exists public.genius_topic_ledger (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references auth.users (id) on delete cascade,
  user_id uuid not null,
  conversation_id text not null,
  topic_key text not null check (length(topic_key) between 1 and 80),
  title text not null check (length(title) <= 200),
  keywords text[] not null default '{}',
  status text not null default 'active' check (status in ('active', 'parked', 'completed')),
  summary text not null default '' check (length(summary) <= 4000),
  last_message_id text,
  provenance jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, conversation_id, topic_key)
);
create unique index if not exists genius_topic_ledger_one_active_idx on public.genius_topic_ledger (tenant_id, conversation_id) where status = 'active';
alter table public.genius_topic_ledger enable row level security;
revoke insert, update, delete on public.genius_topic_ledger from anon, authenticated;
drop policy if exists genius_topic_ledger_select_own on public.genius_topic_ledger;
create policy genius_topic_ledger_select_own on public.genius_topic_ledger for select to authenticated using (tenant_id = auth.uid());
drop trigger if exists genius_topic_ledger_set_updated_at on public.genius_topic_ledger;
create trigger genius_topic_ledger_set_updated_at before update on public.genius_topic_ledger for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- design drafts (user decisions vs assistant suggestions, versioned)
create table if not exists public.genius_design_drafts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references auth.users (id) on delete cascade,
  user_id uuid not null,
  conversation_id text not null,
  topic_key text,
  title text not null check (length(title) <= 200),
  version integer not null default 1 check (version >= 1),
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  status text not null default 'open' check (status in ('open', 'compiled', 'abandoned')),
  compiled_action_id uuid references public.genius_pending_actions (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists genius_design_drafts_open_idx on public.genius_design_drafts (tenant_id, conversation_id, status, updated_at desc);
alter table public.genius_design_drafts enable row level security;
revoke insert, update, delete on public.genius_design_drafts from anon, authenticated;
drop policy if exists genius_design_drafts_select_own on public.genius_design_drafts;
create policy genius_design_drafts_select_own on public.genius_design_drafts for select to authenticated using (tenant_id = auth.uid());
drop trigger if exists genius_design_drafts_set_updated_at on public.genius_design_drafts;
create trigger genius_design_drafts_set_updated_at before update on public.genius_design_drafts for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- entity register ("that deal", "usko" -> a canonical record)
create table if not exists public.genius_entity_register (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references auth.users (id) on delete cascade,
  user_id uuid not null,
  conversation_id text not null,
  mention text not null check (length(mention) between 1 and 200),
  module_id text not null,
  record_id text not null,
  source_message_id text,
  created_at timestamptz not null default now()
);
create index if not exists genius_entity_register_conv_idx on public.genius_entity_register (tenant_id, conversation_id, created_at desc);
alter table public.genius_entity_register enable row level security;
revoke insert, update, delete on public.genius_entity_register from anon, authenticated;
drop policy if exists genius_entity_register_select_own on public.genius_entity_register;
create policy genius_entity_register_select_own on public.genius_entity_register for select to authenticated using (tenant_id = auth.uid());

-- ---------------------------------------------------------------- canonical domain events + transactional outbox
create table if not exists public.genius_domain_events (
  id uuid primary key default gen_random_uuid(),
  event_id text not null unique,
  tenant_id uuid not null references auth.users (id) on delete cascade,
  type text not null check (type in ('record.created', 'record.updated', 'record.deleted', 'record.restored', 'field.changed')),
  module_id text not null,
  record_id text not null,
  actor_user_id uuid,
  before_value jsonb,
  after_value jsonb,
  changed_fields text[] not null default '{}',
  causation jsonb,
  correlation_id text,
  occurred_at timestamptz not null default now()
);
create index if not exists genius_domain_events_record_idx on public.genius_domain_events (tenant_id, record_id, occurred_at desc);
alter table public.genius_domain_events enable row level security;
revoke insert, update, delete on public.genius_domain_events from anon, authenticated;
drop policy if exists genius_domain_events_select_own on public.genius_domain_events;
create policy genius_domain_events_select_own on public.genius_domain_events for select to authenticated using (tenant_id = auth.uid());
drop trigger if exists genius_domain_events_append_only on public.genius_domain_events;
create trigger genius_domain_events_append_only before update on public.genius_domain_events for each row execute function public.genius_append_only();

create table if not exists public.genius_outbox (
  id uuid primary key default gen_random_uuid(),
  event_id text not null unique references public.genius_domain_events (event_id) on delete cascade,
  tenant_id uuid not null references auth.users (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'dispatched', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  dispatched_at timestamptz
);
create index if not exists genius_outbox_pending_idx on public.genius_outbox (status, next_attempt_at) where status = 'pending';
alter table public.genius_outbox enable row level security;
revoke insert, update, delete on public.genius_outbox from anon, authenticated;
drop policy if exists genius_outbox_select_own on public.genius_outbox;
create policy genius_outbox_select_own on public.genius_outbox for select to authenticated using (tenant_id = auth.uid());

-- event + outbox row in ONE transaction; a repeated event id is a no-op (returns false)
create or replace function public.genius_emit_event(p_event_id text, p_tenant uuid, p_type text, p_module text, p_record text, p_actor uuid, p_before jsonb, p_after jsonb, p_changed text[], p_causation jsonb default null, p_correlation text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  inserted integer;
begin
  if p_tenant is null or p_event_id is null then
    raise exception 'tenant and event id are required';
  end if;
  insert into public.genius_domain_events (event_id, tenant_id, type, module_id, record_id, actor_user_id, before_value, after_value, changed_fields, causation, correlation_id)
  values (p_event_id, p_tenant, p_type, p_module, p_record, p_actor, p_before, p_after, coalesce(p_changed, '{}'), p_causation, p_correlation)
  on conflict (event_id) do nothing;
  get diagnostics inserted = row_count;
  if inserted = 0 then
    return false;
  end if;
  insert into public.genius_outbox (event_id, tenant_id) values (p_event_id, p_tenant);
  return true;
end;
$$;
revoke all on function public.genius_emit_event(text, uuid, text, text, text, uuid, jsonb, jsonb, text[], jsonb, text) from public, anon, authenticated;
grant execute on function public.genius_emit_event(text, uuid, text, text, text, uuid, jsonb, jsonb, text[], jsonb, text) to service_role;

-- ---------------------------------------------------------------- workflow executions (history, retry, dead letter)
create table if not exists public.genius_workflow_executions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references auth.users (id) on delete cascade,
  workflow_id text not null,
  workflow_version integer not null default 1,
  event_id text not null references public.genius_domain_events (event_id) on delete cascade,
  idempotency_key text not null unique,
  status text not null check (status in ('skipped', 'succeeded', 'failed', 'retrying', 'dead_letter', 'dry_run')),
  attempts integer not null default 0 check (attempts >= 0),
  steps jsonb not null default '[]'::jsonb check (jsonb_typeof(steps) = 'array'),
  reason text,
  next_attempt_at timestamptz,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists genius_workflow_executions_wf_idx on public.genius_workflow_executions (tenant_id, workflow_id, started_at desc);
create index if not exists genius_workflow_executions_retry_idx on public.genius_workflow_executions (status, next_attempt_at) where status in ('retrying', 'dead_letter');
alter table public.genius_workflow_executions enable row level security;
revoke insert, update, delete on public.genius_workflow_executions from anon, authenticated;
drop policy if exists genius_workflow_executions_select_own on public.genius_workflow_executions;
create policy genius_workflow_executions_select_own on public.genius_workflow_executions for select to authenticated using (tenant_id = auth.uid());

-- ---------------------------------------------------------------- typed chat events (resume after reconnect)
create table if not exists public.genius_chat_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references auth.users (id) on delete cascade,
  conversation_id text not null,
  run_id text not null,
  seq integer not null check (seq >= 0),
  schema_version integer not null default 1,
  type text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (run_id, seq)
);
create index if not exists genius_chat_events_conv_idx on public.genius_chat_events (tenant_id, conversation_id, created_at);
alter table public.genius_chat_events enable row level security;
revoke insert, update, delete on public.genius_chat_events from anon, authenticated;
drop policy if exists genius_chat_events_select_own on public.genius_chat_events;
create policy genius_chat_events_select_own on public.genius_chat_events for select to authenticated using (tenant_id = auth.uid());
