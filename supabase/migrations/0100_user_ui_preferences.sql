-- GeniCRM 0100: per-user UI preferences (sidebar layout, saved views, actions-menu setup, favicon overrides).
-- Idempotent and non-destructive. Requires 0001 (set_updated_at).
-- One row per (user, scope, key). `scope` is a workspace id or 'account'. Values are UI layout only, never secrets.

create table if not exists public.user_ui_preferences (
  user_id uuid not null references auth.users (id) on delete cascade,
  scope text not null check (length(scope) between 1 and 120),
  pref_key text not null check (pref_key ~ '^[a-z0-9][a-z0-9_.:-]{0,159}$'),
  value jsonb not null default 'null'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, scope, pref_key)
);

-- a preference is small layout data: refuse anything that is clearly not that
alter table public.user_ui_preferences drop constraint if exists user_ui_preferences_value_size;
alter table public.user_ui_preferences add constraint user_ui_preferences_value_size check (pg_column_size(value) <= 262144);

create index if not exists user_ui_preferences_user_idx on public.user_ui_preferences (user_id, updated_at desc);

alter table public.user_ui_preferences enable row level security;
revoke all on public.user_ui_preferences from anon;
grant select, insert, update, delete on public.user_ui_preferences to authenticated;

drop policy if exists user_ui_preferences_select_own on public.user_ui_preferences;
create policy user_ui_preferences_select_own on public.user_ui_preferences
  for select to authenticated using (user_id = auth.uid());

drop policy if exists user_ui_preferences_insert_own on public.user_ui_preferences;
create policy user_ui_preferences_insert_own on public.user_ui_preferences
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists user_ui_preferences_update_own on public.user_ui_preferences;
create policy user_ui_preferences_update_own on public.user_ui_preferences
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists user_ui_preferences_delete_own on public.user_ui_preferences;
create policy user_ui_preferences_delete_own on public.user_ui_preferences
  for delete to authenticated using (user_id = auth.uid());
