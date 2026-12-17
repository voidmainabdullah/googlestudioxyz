-- GeniCRM 0101: append-only audit trail of important CRM changes (sensitive actions, permanent deletes, permission and
-- financial changes, large exports). Rows flagged `notify_admins` are also readable by owners/admins as notifications.
-- Idempotent and non-destructive. Requires 0001 (is_owner).

create table if not exists public.crm_audit_events (
  id bigint generated always as identity primary key,
  -- no foreign key on purpose: the trail outlives the account and an append-only row can never be rewritten to null
  actor_id uuid not null default auth.uid(),
  workspace_id text,
  action text not null check (length(action) between 1 and 80),
  entity text not null check (length(entity) between 1 and 40),
  entity_id text,
  module_id text,
  severity text not null default 'info' check (severity in ('info', 'notice', 'warning', 'critical')),
  summary text not null default '' check (length(summary) <= 2000),
  details jsonb not null default '{}'::jsonb check (pg_column_size(details) <= 65536),
  notify_admins boolean not null default false,
  client_event_id text,
  created_at timestamptz not null default now()
);

create index if not exists crm_audit_events_actor_idx on public.crm_audit_events (actor_id, created_at desc);
create index if not exists crm_audit_events_notify_idx on public.crm_audit_events (created_at desc) where notify_admins;
-- a retried client write never lands twice
create unique index if not exists crm_audit_events_client_event_uidx on public.crm_audit_events (actor_id, client_event_id);

alter table public.crm_audit_events enable row level security;
revoke all on public.crm_audit_events from anon;
revoke update, delete on public.crm_audit_events from authenticated;
grant select, insert on public.crm_audit_events to authenticated;

drop policy if exists crm_audit_events_insert_own on public.crm_audit_events;
create policy crm_audit_events_insert_own on public.crm_audit_events
  for insert to authenticated with check (actor_id = auth.uid());

drop policy if exists crm_audit_events_select on public.crm_audit_events;
create policy crm_audit_events_select on public.crm_audit_events
  for select to authenticated using (actor_id = auth.uid() or (notify_admins and public.is_owner()));

create or replace function public.crm_audit_block_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'crm_audit_events is append-only';
end;
$$;

drop trigger if exists crm_audit_events_no_update on public.crm_audit_events;
create trigger crm_audit_events_no_update before update or delete on public.crm_audit_events
  for each row execute function public.crm_audit_block_mutation();
