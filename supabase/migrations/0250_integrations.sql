-- GeniCRM 0250: integration connector framework, WhatsApp Business, email + automations, support tickets (native + Zendesk).
-- Idempotent and non-destructive. Requires 0001 (set_updated_at, is_owner) and 0004.
--
-- Every table here is written ONLY by the server with the service-role key, after the caller's session is verified
-- (src/server/integrations). Clients get no insert/update/delete grants, and credentials are never readable by clients:
-- integration_connections has no client policy at all, and credentials_enc holds AES-GCM ciphertext
-- (key: INTEGRATIONS_ENCRYPTION_KEY, server env only). Disconnecting clears credentials; it never deletes CRM data.

-- ---------------------------------------------------------------- connections
create table if not exists public.integration_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider ~ '^[a-z][a-z0-9_]{1,40}$'),
  status text not null default 'pending' check (status in ('pending', 'connected', 'error', 'disconnected')),
  account_label text,
  external_id text,
  credentials_enc text,
  config jsonb not null default '{}'::jsonb,
  sync_prefs jsonb not null default '{}'::jsonb,
  scopes text[] not null default '{}',
  last_error text,
  last_error_at timestamptz,
  last_sync_at timestamptz,
  sync_cursor text,
  connected_at timestamptz,
  disconnected_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, provider)
);
create index if not exists integration_connections_external_idx on public.integration_connections (provider, external_id) where external_id is not null;
alter table public.integration_connections enable row level security;
revoke all on public.integration_connections from anon, authenticated;
drop trigger if exists integration_connections_set_updated_at on public.integration_connections;
create trigger integration_connections_set_updated_at before update on public.integration_connections for each row execute function public.set_updated_at();

create table if not exists public.integration_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null,
  level text not null default 'info' check (level in ('info', 'warning', 'error')),
  message text not null,
  created_at timestamptz not null default now()
);
create index if not exists integration_events_user_idx on public.integration_events (user_id, provider, created_at desc);
alter table public.integration_events enable row level security;
revoke insert, update, delete on public.integration_events from anon, authenticated;
drop policy if exists integration_events_select_own on public.integration_events;
create policy integration_events_select_own on public.integration_events for select to authenticated using (user_id = auth.uid());

create table if not exists public.integration_oauth_states (
  state text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null,
  redirect_uri text not null,
  code_verifier text,
  created_at timestamptz not null default now()
);
alter table public.integration_oauth_states enable row level security;
revoke all on public.integration_oauth_states from anon, authenticated;

-- ---------------------------------------------------------------- WhatsApp
create table if not exists public.whatsapp_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  phone_number_id text not null,
  wa_id text not null,
  profile_name text,
  contact_ref text,
  contact_label text,
  company_ref text,
  last_message_at timestamptz,
  last_inbound_at timestamptz,
  last_preview text,
  unread integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, phone_number_id, wa_id)
);
create index if not exists whatsapp_conversations_user_idx on public.whatsapp_conversations (user_id, last_message_at desc);
alter table public.whatsapp_conversations enable row level security;
revoke insert, update, delete on public.whatsapp_conversations from anon, authenticated;
drop policy if exists whatsapp_conversations_select_own on public.whatsapp_conversations;
create policy whatsapp_conversations_select_own on public.whatsapp_conversations for select to authenticated using (user_id = auth.uid());
drop trigger if exists whatsapp_conversations_set_updated_at on public.whatsapp_conversations;
create trigger whatsapp_conversations_set_updated_at before update on public.whatsapp_conversations for each row execute function public.set_updated_at();

create table if not exists public.whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  conversation_id uuid not null references public.whatsapp_conversations (id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  wa_message_id text,
  type text not null default 'text',
  body text,
  media_id text,
  media_mime text,
  media_name text,
  template_name text,
  status text not null default 'pending' check (status in ('pending', 'sent', 'delivered', 'read', 'failed', 'received')),
  error text,
  source text not null default 'manual',
  rule_id uuid,
  record_ref text,
  payload jsonb not null default '{}'::jsonb,
  status_updated_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists whatsapp_messages_wamid_idx on public.whatsapp_messages (wa_message_id) where wa_message_id is not null;
create index if not exists whatsapp_messages_conv_idx on public.whatsapp_messages (conversation_id, created_at);
alter table public.whatsapp_messages enable row level security;
revoke insert, update, delete on public.whatsapp_messages from anon, authenticated;
drop policy if exists whatsapp_messages_select_own on public.whatsapp_messages;
create policy whatsapp_messages_select_own on public.whatsapp_messages for select to authenticated using (user_id = auth.uid());

-- ---------------------------------------------------------------- email
create table if not exists public.email_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  provider text not null,
  provider_message_id text,
  from_address text,
  to_address text not null,
  subject text,
  body_text text,
  body_html text,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed', 'received')),
  error text,
  source text not null default 'manual',
  rule_id uuid,
  record_ref text,
  module_ref text,
  contact_ref text,
  ticket_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists email_messages_user_idx on public.email_messages (user_id, created_at desc);
alter table public.email_messages enable row level security;
revoke insert, update, delete on public.email_messages from anon, authenticated;
drop policy if exists email_messages_select_own on public.email_messages;
create policy email_messages_select_own on public.email_messages for select to authenticated using (user_id = auth.uid());

-- ---------------------------------------------------------------- templates + automation rules (email and WhatsApp, independent)
create table if not exists public.message_templates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  channel text not null check (channel in ('email', 'whatsapp')),
  module_ref text,
  name text not null check (length(name) between 1 and 120),
  subject text,
  body text not null default '',
  wa_template_name text,
  wa_language text,
  wa_params text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists message_templates_user_idx on public.message_templates (user_id, channel);
alter table public.message_templates enable row level security;
revoke insert, update, delete on public.message_templates from anon, authenticated;
drop policy if exists message_templates_select_own on public.message_templates;
create policy message_templates_select_own on public.message_templates for select to authenticated using (user_id = auth.uid());
drop trigger if exists message_templates_set_updated_at on public.message_templates;
create trigger message_templates_set_updated_at before update on public.message_templates for each row execute function public.set_updated_at();

create table if not exists public.automation_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  channel text not null check (channel in ('email', 'whatsapp')),
  name text not null check (length(name) between 1 and 120),
  trigger text not null check (trigger in ('record.created', 'form.submitted', 'email.inbound', 'whatsapp.inbound')),
  module_ref text,
  form_ref text,
  template_id uuid references public.message_templates (id) on delete set null,
  recipient_field text,
  conditions jsonb not null default '{}'::jsonb,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists automation_rules_user_idx on public.automation_rules (user_id, channel, trigger);
alter table public.automation_rules enable row level security;
revoke insert, update, delete on public.automation_rules from anon, authenticated;
drop policy if exists automation_rules_select_own on public.automation_rules;
create policy automation_rules_select_own on public.automation_rules for select to authenticated using (user_id = auth.uid());
drop trigger if exists automation_rules_set_updated_at on public.automation_rules;
create trigger automation_rules_set_updated_at before update on public.automation_rules for each row execute function public.set_updated_at();

-- one run per rule and record/sender: the unique key makes a repeated event a no-op
create table if not exists public.automation_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  rule_id uuid references public.automation_rules (id) on delete set null,
  channel text not null,
  trigger text not null,
  dedupe_key text not null,
  recipient text,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed', 'skipped')),
  detail text,
  message_id uuid,
  created_at timestamptz not null default now(),
  unique (user_id, dedupe_key)
);
create index if not exists automation_runs_user_idx on public.automation_runs (user_id, created_at desc);
alter table public.automation_runs enable row level security;
revoke insert, update, delete on public.automation_runs from anon, authenticated;
drop policy if exists automation_runs_select_own on public.automation_runs;
create policy automation_runs_select_own on public.automation_runs for select to authenticated using (user_id = auth.uid());

-- ---------------------------------------------------------------- support tickets
create table if not exists public.support_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  mode text not null default 'native' check (mode in ('native', 'zendesk', 'both')),
  categories text[] not null default array['General', 'Billing', 'Technical', 'Account', 'Feature request'],
  email_to_ticket boolean not null default false,
  email_replies boolean not null default true,
  next_number integer not null default 1,
  updated_at timestamptz not null default now()
);
alter table public.support_settings enable row level security;
revoke insert, update, delete on public.support_settings from anon, authenticated;
drop policy if exists support_settings_select_own on public.support_settings;
create policy support_settings_select_own on public.support_settings for select to authenticated using (user_id = auth.uid());

create table if not exists public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  number integer not null,
  subject text not null check (length(subject) between 1 and 300),
  description text not null default '',
  status text not null default 'open' check (status in ('open', 'pending', 'in_progress', 'resolved')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  category text,
  assignee_id text,
  assignee_name text,
  requester_name text,
  requester_email text,
  requester_phone text,
  contact_ref text,
  company_ref text,
  contact_label text,
  company_label text,
  source text not null default 'native' check (source in ('native', 'zendesk', 'email', 'whatsapp', 'form')),
  zendesk_id bigint,
  zendesk_updated_at timestamptz,
  local_updated_at timestamptz not null default now(),
  synced_at timestamptz,
  first_response_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, number)
);
create unique index if not exists support_tickets_zendesk_idx on public.support_tickets (user_id, zendesk_id) where zendesk_id is not null;
create index if not exists support_tickets_user_idx on public.support_tickets (user_id, status, updated_at desc);
alter table public.support_tickets enable row level security;
revoke insert, update, delete on public.support_tickets from anon, authenticated;
drop policy if exists support_tickets_select_own on public.support_tickets;
create policy support_tickets_select_own on public.support_tickets for select to authenticated using (user_id = auth.uid());
drop trigger if exists support_tickets_set_updated_at on public.support_tickets;
create trigger support_tickets_set_updated_at before update on public.support_tickets for each row execute function public.set_updated_at();

create table if not exists public.support_ticket_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  ticket_id uuid not null references public.support_tickets (id) on delete cascade,
  kind text not null check (kind in ('created', 'comment', 'note', 'status', 'priority', 'assign', 'category', 'attachment', 'link', 'sync', 'email')),
  body text,
  author text,
  is_public boolean not null default false,
  attachment jsonb,
  zendesk_comment_id bigint,
  created_at timestamptz not null default now()
);
create index if not exists support_ticket_events_ticket_idx on public.support_ticket_events (ticket_id, created_at);
create unique index if not exists support_ticket_events_zd_idx on public.support_ticket_events (ticket_id, zendesk_comment_id) where zendesk_comment_id is not null;
alter table public.support_ticket_events enable row level security;
revoke insert, update, delete on public.support_ticket_events from anon, authenticated;
drop policy if exists support_ticket_events_select_own on public.support_ticket_events;
create policy support_ticket_events_select_own on public.support_ticket_events for select to authenticated using (user_id = auth.uid());

-- atomic per-user ticket numbers
create or replace function public.next_ticket_number(p_user uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare n integer;
begin
  insert into public.support_settings (user_id) values (p_user) on conflict (user_id) do nothing;
  update public.support_settings set next_number = next_number + 1, updated_at = now() where user_id = p_user returning next_number - 1 into n;
  return n;
end;
$$;
revoke all on function public.next_ticket_number(uuid) from public, anon, authenticated;
grant execute on function public.next_ticket_number(uuid) to service_role;

-- private bucket for ticket attachments; only the server (service role) reads and writes it, downloads use signed URLs
insert into storage.buckets (id, name, public, file_size_limit)
values ('support-attachments', 'support-attachments', false, 10485760)
on conflict (id) do nothing;

-- expire abandoned OAuth attempts
create or replace function public.purge_integration_oauth_states()
returns void language sql security definer set search_path = public as $$
  delete from public.integration_oauth_states where created_at < now() - interval '1 hour';
$$;
revoke all on function public.purge_integration_oauth_states() from public, anon, authenticated;
grant execute on function public.purge_integration_oauth_states() to service_role;
