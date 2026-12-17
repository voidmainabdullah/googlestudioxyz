-- Booking pages (Calendly-style), bookings, reminders, busy blocks, Zoom / Google Meet meetings and their OAuth tokens.
-- Idempotent. Every write goes through the server (service role) after it has authorised the caller; signed-in users may
-- only READ their own rows. OAuth tokens and OAuth states are never readable by any client.

create extension if not exists btree_gist;
create extension if not exists pgcrypto;

create table if not exists public.booking_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  display_name text not null default '',
  timezone text not null default 'UTC',
  weekly jsonb not null default '[]'::jsonb,
  overrides jsonb not null default '[]'::jsonb,
  min_notice_minutes integer not null default 240 check (min_notice_minutes >= 0),
  max_window_days integer not null default 60 check (max_window_days between 1 and 365),
  buffer_before integer not null default 0 check (buffer_before between 0 and 240),
  buffer_after integer not null default 0 check (buffer_after between 0 and 240),
  slot_interval integer check (slot_interval is null or slot_interval between 5 and 240),
  daily_limit integer check (daily_limit is null or daily_limit between 1 and 50),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.meeting_types (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  title text not null check (length(title) between 1 and 120),
  description text not null default '',
  duration_minutes integer not null check (duration_minutes between 5 and 720),
  duration_options integer[] not null default '{}',
  buffer_before integer check (buffer_before is null or buffer_before between 0 and 240),
  buffer_after integer check (buffer_after is null or buffer_after between 0 and 240),
  location text not null default 'none' check (location in ('none', 'zoom', 'google_meet', 'phone', 'in_person', 'custom')),
  location_detail text not null default '',
  color text not null default '#3ea1ff',
  reminder_minutes integer[] not null default '{1440,60}',
  active boolean not null default true,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, slug)
);
create index if not exists meeting_types_user_idx on public.meeting_types (user_id, position);

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  meeting_type_id uuid references public.meeting_types (id) on delete set null,
  title text not null,
  start_at timestamptz not null,
  end_at timestamptz not null,
  -- the meeting widened by its buffers; the exclusion constraint below keeps two confirmed blocks of one host apart
  block_start timestamptz not null,
  block_end timestamptz not null,
  status text not null default 'confirmed' check (status in ('confirmed', 'cancelled')),
  invitee_name text not null check (length(invitee_name) between 1 and 200),
  invitee_email text not null check (length(invitee_email) between 3 and 320),
  invitee_timezone text not null default 'UTC',
  invitee_phone text not null default '',
  company text not null default '',
  notes text not null default '',
  manage_token_hash text not null unique,
  location text not null default 'none',
  location_detail text not null default '',
  join_url text not null default '',
  provider_meeting_id text not null default '',
  passcode text not null default '',
  video_meeting_id uuid,
  email_status text not null default 'pending',
  rescheduled_from uuid references public.bookings (id) on delete set null,
  cancelled_at timestamptz,
  cancel_reason text not null default '',
  cancelled_by text not null default '',
  crm_synced_at timestamptz,
  crm_record_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_at > start_at),
  check (block_end > block_start)
);
create index if not exists bookings_user_start_idx on public.bookings (user_id, start_at);
create index if not exists bookings_unsynced_idx on public.bookings (user_id) where crm_synced_at is null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'bookings_no_overlap') then
    alter table public.bookings
      add constraint bookings_no_overlap
      exclude using gist (user_id with =, tstzrange(block_start, block_end, '[)') with &&)
      where (status = 'confirmed');
  end if;
end $$;

create table if not exists public.booking_reminders (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete cascade,
  send_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts integer not null default 0,
  last_error text not null default '',
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists booking_reminders_due_idx on public.booking_reminders (send_at) where status = 'pending';

-- calendar time the host is busy (pushed from the CRM calendar); bookings and Google free/busy are checked separately
create table if not exists public.busy_blocks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source text not null default 'crm',
  external_id text not null,
  title text not null default 'Busy',
  start_at timestamptz not null,
  end_at timestamptz not null,
  updated_at timestamptz not null default now(),
  unique (user_id, source, external_id),
  check (end_at > start_at)
);
create index if not exists busy_blocks_user_idx on public.busy_blocks (user_id, start_at);

create table if not exists public.meeting_oauth_tokens (
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('zoom', 'google')),
  workspace_id text not null default '',
  access_token text not null,
  refresh_token text not null default '',
  expires_at timestamptz,
  scope text not null default '',
  account_email text not null default '',
  account_id text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, provider)
);

create table if not exists public.meeting_oauth_states (
  state text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('zoom', 'google')),
  return_to text not null default '/meetings',
  created_at timestamptz not null default now()
);

create table if not exists public.video_meetings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('zoom', 'google_meet')),
  status text not null default 'scheduled' check (status in ('scheduled', 'cancelled')),
  title text not null,
  description text not null default '',
  start_at timestamptz not null,
  duration_minutes integer not null check (duration_minutes between 5 and 1440),
  timezone text not null default 'UTC',
  recurrence jsonb,
  participants jsonb not null default '[]'::jsonb,
  join_url text not null default '',
  host_url text not null default '',
  provider_meeting_id text not null default '',
  passcode text not null default '',
  calendar_event_id text not null default '',
  booking_id uuid references public.bookings (id) on delete set null,
  crm_link jsonb not null default '{}'::jsonb,
  invitation_status text not null default '',
  sequence integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists video_meetings_user_idx on public.video_meetings (user_id, start_at);

create table if not exists public.video_meeting_history (
  id bigserial primary key,
  meeting_id uuid not null references public.video_meetings (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  action text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists video_meeting_history_idx on public.video_meeting_history (meeting_id, created_at);

alter table public.booking_profiles enable row level security;
alter table public.meeting_types enable row level security;
alter table public.bookings enable row level security;
alter table public.booking_reminders enable row level security;
alter table public.busy_blocks enable row level security;
alter table public.meeting_oauth_tokens enable row level security;
alter table public.meeting_oauth_states enable row level security;
alter table public.video_meetings enable row level security;
alter table public.video_meeting_history enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where policyname = 'booking_profiles_read_own') then
    create policy booking_profiles_read_own on public.booking_profiles for select using (auth.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies where policyname = 'meeting_types_read_own') then
    create policy meeting_types_read_own on public.meeting_types for select using (auth.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies where policyname = 'bookings_read_own') then
    create policy bookings_read_own on public.bookings for select using (auth.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies where policyname = 'busy_blocks_read_own') then
    create policy busy_blocks_read_own on public.busy_blocks for select using (auth.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies where policyname = 'video_meetings_read_own') then
    create policy video_meetings_read_own on public.video_meetings for select using (auth.uid() = user_id);
  end if;
  if not exists (select 1 from pg_policies where policyname = 'video_meeting_history_read_own') then
    create policy video_meeting_history_read_own on public.video_meeting_history for select using (auth.uid() = user_id);
  end if;
end $$;
-- no policies on booking_reminders, meeting_oauth_tokens, meeting_oauth_states: service role only

revoke all on public.meeting_oauth_tokens from anon, authenticated;
revoke all on public.meeting_oauth_states from anon, authenticated;
