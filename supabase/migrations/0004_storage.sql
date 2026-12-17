-- GeniCRM 0004: per-user storage allocation, file registry, quota-checked upload reservation, private bucket + Storage RLS.
-- Idempotent and non-destructive. Requires 0003.
--
-- The limit is read from the user's effective plan (plans.storage_bytes); nothing about size is hardcoded in the app.
-- Uploads go through the server: reserve_upload() atomically checks the quota and reserves the bytes in ONE statement
-- (UPDATE ... WHERE used + reserved + size <= limit), so concurrent uploads cannot jointly exceed the limit.

create table if not exists public.storage_usage (
  user_id uuid primary key references auth.users (id) on delete cascade,
  used_bytes bigint not null default 0 check (used_bytes >= 0),
  reserved_bytes bigint not null default 0 check (reserved_bytes >= 0),
  updated_at timestamptz not null default now()
);
alter table public.storage_usage enable row level security;
revoke insert, update, delete on public.storage_usage from anon, authenticated;
drop policy if exists storage_usage_select_own on public.storage_usage;
create policy storage_usage_select_own on public.storage_usage for select to authenticated using (user_id = auth.uid() or public.is_owner());

create table if not exists public.user_files (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  bucket text not null default 'user-files',
  object_path text not null unique,
  file_name text not null check (length(file_name) between 1 and 255),
  mime_type text,
  size_bytes bigint not null check (size_bytes >= 0),
  status text not null default 'pending' check (status in ('pending', 'ready', 'deleted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists user_files_owner_idx on public.user_files (owner_id, status, created_at desc);
alter table public.user_files enable row level security;
revoke insert, update, delete on public.user_files from anon, authenticated;
drop trigger if exists user_files_set_updated_at on public.user_files;
create trigger user_files_set_updated_at before update on public.user_files for each row execute function public.set_updated_at();
drop policy if exists user_files_select_own on public.user_files;
create policy user_files_select_own on public.user_files for select to authenticated using ((owner_id = auth.uid() and status = 'ready') or public.is_owner());

-- ---------------------------------------------------------------- limit lookup
create or replace function public.user_storage_limit(p_user uuid)
returns bigint
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((select storage_bytes from public.plans where id = public.effective_plan_id(p_user)), 0);
$$;

-- ---------------------------------------------------------------- reserve / finalize / abort / delete / recalculate
create or replace function public.reserve_upload(
  p_user uuid,
  p_file_id uuid,
  p_file_name text,
  p_mime text,
  p_size bigint,
  p_max_file_bytes bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_limit bigint := public.user_storage_limit(p_user);
  u public.storage_usage;
  v_path text;
  v_safe text;
  v_stale bigint;
begin
  if p_size is null or p_size < 0 then
    raise exception 'size must be zero or positive';
  end if;
  if p_max_file_bytes is not null and p_size > p_max_file_bytes then
    return jsonb_build_object('ok', false, 'code', 'file_too_large', 'max_file_bytes', p_max_file_bytes, 'size', p_size);
  end if;

  insert into public.storage_usage (user_id) values (p_user) on conflict (user_id) do nothing;

  -- uploads that never finished (crashed request) stop holding space after an hour
  with s as (
    update public.user_files set status = 'deleted'
     where owner_id = p_user and status = 'pending' and created_at < now() - interval '1 hour'
    returning size_bytes
  )
  select coalesce(sum(size_bytes), 0) into v_stale from s;
  if v_stale > 0 then
    update public.storage_usage set reserved_bytes = greatest(reserved_bytes - v_stale, 0), updated_at = now() where user_id = p_user;
  end if;

  -- the atomic check-and-reserve: one statement, evaluated under the row lock
  update public.storage_usage
     set reserved_bytes = reserved_bytes + p_size, updated_at = now()
   where user_id = p_user and used_bytes + reserved_bytes + p_size <= v_limit
  returning * into u;

  if not found then
    select * into u from public.storage_usage where user_id = p_user;
    return jsonb_build_object('ok', false, 'code', 'quota_exceeded', 'used_bytes', u.used_bytes + u.reserved_bytes, 'limit_bytes', v_limit,
      'remaining_bytes', greatest(v_limit - u.used_bytes - u.reserved_bytes, 0), 'size', p_size);
  end if;

  v_safe := regexp_replace(coalesce(nullif(p_file_name, ''), 'file'), '[^A-Za-z0-9._-]+', '_', 'g');
  -- runs of dots collapse and leading dots go, so a name can never become a ".." path segment
  v_safe := regexp_replace(regexp_replace(v_safe, '\.{2,}', '.', 'g'), '^\.+', '');
  v_safe := left(coalesce(nullif(v_safe, ''), 'file'), 120);
  v_path := p_user::text || '/' || p_file_id::text || '/' || v_safe;

  insert into public.user_files (id, owner_id, object_path, file_name, mime_type, size_bytes, status)
  values (p_file_id, p_user, v_path, left(p_file_name, 255), p_mime, p_size, 'pending');

  return jsonb_build_object('ok', true, 'file_id', p_file_id, 'object_path', v_path, 'used_bytes', u.used_bytes + u.reserved_bytes, 'limit_bytes', v_limit);
end;
$$;

create or replace function public.finalize_upload(p_user uuid, p_file_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  f public.user_files;
begin
  select * into f from public.user_files where id = p_file_id and owner_id = p_user for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'unknown_file');
  end if;
  if f.status = 'ready' then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;
  if f.status <> 'pending' then
    return jsonb_build_object('ok', false, 'code', 'not_pending');
  end if;
  update public.storage_usage
     set reserved_bytes = greatest(reserved_bytes - f.size_bytes, 0), used_bytes = used_bytes + f.size_bytes, updated_at = now()
   where user_id = p_user;
  update public.user_files set status = 'ready' where id = f.id;
  return jsonb_build_object('ok', true, 'duplicate', false);
end;
$$;

create or replace function public.abort_upload(p_user uuid, p_file_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  f public.user_files;
begin
  select * into f from public.user_files where id = p_file_id and owner_id = p_user for update;
  if not found or f.status <> 'pending' then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;
  update public.storage_usage set reserved_bytes = greatest(reserved_bytes - f.size_bytes, 0), updated_at = now() where user_id = p_user;
  update public.user_files set status = 'deleted' where id = f.id;
  return jsonb_build_object('ok', true, 'duplicate', false);
end;
$$;

-- Marks the file deleted and releases its bytes; returns the object path so the server can remove the object itself.
create or replace function public.delete_user_file(p_user uuid, p_file_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  f public.user_files;
begin
  select * into f from public.user_files where id = p_file_id and owner_id = p_user for update;
  if not found or f.status = 'deleted' then
    return jsonb_build_object('ok', false, 'code', 'unknown_file');
  end if;
  if f.status = 'ready' then
    update public.storage_usage set used_bytes = greatest(used_bytes - f.size_bytes, 0), updated_at = now() where user_id = p_user;
  else
    update public.storage_usage set reserved_bytes = greatest(reserved_bytes - f.size_bytes, 0), updated_at = now() where user_id = p_user;
  end if;
  update public.user_files set status = 'deleted' where id = f.id;
  return jsonb_build_object('ok', true, 'bucket', f.bucket, 'object_path', f.object_path);
end;
$$;

-- Rebuilds the counters from the file registry (self-heals drift, e.g. after a manual cleanup).
create or replace function public.recalculate_storage(p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_used bigint;
  v_reserved bigint;
begin
  insert into public.storage_usage (user_id) values (p_user) on conflict (user_id) do nothing;
  perform 1 from public.storage_usage where user_id = p_user for update;
  select coalesce(sum(size_bytes) filter (where status = 'ready'), 0), coalesce(sum(size_bytes) filter (where status = 'pending' and created_at >= now() - interval '1 hour'), 0)
    into v_used, v_reserved
    from public.user_files where owner_id = p_user;
  update public.storage_usage set used_bytes = v_used, reserved_bytes = v_reserved, updated_at = now() where user_id = p_user;
  return jsonb_build_object('ok', true, 'used_bytes', v_used, 'reserved_bytes', v_reserved);
end;
$$;

create or replace function public.get_storage(p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  u public.storage_usage;
  v_limit bigint := public.user_storage_limit(p_user);
begin
  insert into public.storage_usage (user_id) values (p_user) on conflict (user_id) do nothing;
  select * into u from public.storage_usage where user_id = p_user;
  return jsonb_build_object('used_bytes', u.used_bytes + u.reserved_bytes, 'limit_bytes', v_limit, 'remaining_bytes', greatest(v_limit - u.used_bytes - u.reserved_bytes, 0));
end;
$$;

do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = any (array['reserve_upload', 'finalize_upload', 'abort_upload', 'delete_user_file', 'recalculate_storage', 'get_storage', 'user_storage_limit', 'effective_plan_id'])
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
  end loop;
end;
$$;

-- ---------------------------------------------------------------- private bucket + Storage RLS
insert into storage.buckets (id, name, public, file_size_limit)
values ('user-files', 'user-files', false, 104857600)
on conflict (id) do nothing;

-- Owners can read (create signed URLs for) objects in their own folder only: <auth.uid()>/<file id>/<name>.
-- There are intentionally NO insert/update/delete policies: writes go through the server so quota is always checked.
drop policy if exists "genicrm user files read own folder" on storage.objects;
create policy "genicrm user files read own folder" on storage.objects
  for select to authenticated
  using (bucket_id = 'user-files' and (storage.foldername(name))[1] = auth.uid()::text);
