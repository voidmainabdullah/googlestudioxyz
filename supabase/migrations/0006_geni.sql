-- GeniCRM 0006: Geni (the floating AI tasker): conversations, messages, task executions.
-- Completely separate from Studio chat history (which stays in the browser). Idempotent and non-destructive. Requires 0005.
-- Rows are written by the server (service role) after it has authenticated the user; users can read and delete their own.

create table if not exists public.geni_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null default 'New conversation',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists geni_conversations_user_idx on public.geni_conversations (user_id, updated_at desc);
alter table public.geni_conversations enable row level security;
revoke insert, update on public.geni_conversations from anon, authenticated;
drop trigger if exists geni_conversations_set_updated_at on public.geni_conversations;
create trigger geni_conversations_set_updated_at before update on public.geni_conversations for each row execute function public.set_updated_at();
drop policy if exists geni_conversations_select_own on public.geni_conversations;
create policy geni_conversations_select_own on public.geni_conversations for select to authenticated using (user_id = auth.uid());
drop policy if exists geni_conversations_delete_own on public.geni_conversations;
create policy geni_conversations_delete_own on public.geni_conversations for delete to authenticated using (user_id = auth.uid());

create table if not exists public.geni_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.geni_conversations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('user', 'assistant', 'system')),
  content text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists geni_messages_conv_idx on public.geni_messages (conversation_id, created_at);
alter table public.geni_messages enable row level security;
revoke insert, update on public.geni_messages from anon, authenticated;
drop policy if exists geni_messages_select_own on public.geni_messages;
create policy geni_messages_select_own on public.geni_messages for select to authenticated using (user_id = auth.uid());

create table if not exists public.geni_task_executions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  conversation_id uuid not null references public.geni_conversations (id) on delete cascade,
  message_id uuid references public.geni_messages (id) on delete set null,
  status text not null default 'planning' check (status in ('planning', 'awaiting_confirmation', 'running', 'succeeded', 'failed', 'cancelled')),
  -- the plan the model proposed and what actually happened: [{ id, tool, args, status, result?, error?, confirmed? }]
  steps jsonb not null default '[]'::jsonb check (jsonb_typeof(steps) = 'array'),
  reservation_id uuid references public.credit_reservations (id) on delete set null,
  credits_charged integer not null default 0 check (credits_charged >= 0),
  error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists geni_task_executions_user_idx on public.geni_task_executions (user_id, created_at desc);
alter table public.geni_task_executions enable row level security;
revoke insert, update, delete on public.geni_task_executions from anon, authenticated;
drop policy if exists geni_task_executions_select_own on public.geni_task_executions;
create policy geni_task_executions_select_own on public.geni_task_executions for select to authenticated using (user_id = auth.uid());
