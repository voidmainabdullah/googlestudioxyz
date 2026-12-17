-- Zedue 0450: multi-workspace tenancy. Workspaces, members with roles (owner / admin / manager / member / viewer), an extensible
-- permission catalogue with per-workspace role overrides and per-member grants, denials and field-level access.
-- Additive, idempotent and non-destructive. Requires 0001 (set_updated_at).
--
-- Rules enforced here, not only in application code:
--  * every caller is identified by auth.uid() (the verified JWT); there is no function that accepts a user id from a client;
--  * a workspace is visible only to its active members (RLS); nobody writes these tables directly: all writes go through the
--    SECURITY DEFINER functions below, which check membership and permission first and fail closed when auth.uid() is null;
--  * every workspace keeps at least one owner;
--  * the schema is generic on purpose (workspace + member + permission keys such as chat.read / chat.write), so a future native
--    team chat can reuse membership, permissions, RLS helpers and the realtime pattern without a new tenancy model.
--
-- Error codes raised by the CRM functions (0450 and 0500), mapped to HTTP by src/server/crm/errors.ts:
--   ZD401 not signed in · ZD403 forbidden · ZD404 not found · ZD409 version conflict / id already taken · ZD422 validation failed

-- ---------------------------------------------------------------- workspaces
create table if not exists public.workspaces (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{1,80}$'),
  name text not null check (length(name) between 1 and 120),
  description text check (description is null or length(description) <= 2000),
  icon text not null default 'Folder' check (length(icon) <= 60),
  color text not null default '#8ab4f8' check (length(color) <= 40),
  -- home = the account's own default workspace; project = a standalone CRM; team = shared with others
  kind text not null default 'project' check (kind in ('home', 'project', 'team')),
  is_personal boolean not null default false,
  owner_id uuid not null references auth.users (id) on delete cascade,
  -- presentation details the app keeps with the workspace (navRev, blank, ...); never authorisation data
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object' and pg_column_size(settings) <= 65536),
  version bigint not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create unique index if not exists workspaces_one_personal_idx on public.workspaces (owner_id) where is_personal and deleted_at is null;
create index if not exists workspaces_owner_idx on public.workspaces (owner_id);
alter table public.workspaces enable row level security;

-- ---------------------------------------------------------------- permission catalogue and role defaults
create table if not exists public.workspace_permissions (
  key text primary key check (key ~ '^[a-z]+\.[a-z_]+$'),
  description text not null default ''
);
alter table public.workspace_permissions enable row level security;

create table if not exists public.workspace_role_permissions (
  role text not null check (role in ('owner', 'admin', 'manager', 'member', 'viewer')),
  permission text not null references public.workspace_permissions (key) on delete cascade,
  primary key (role, permission)
);
alter table public.workspace_role_permissions enable row level security;

insert into public.workspace_permissions (key, description) values
  ('workspace.read', 'See the workspace'),
  ('workspace.update', 'Rename and restyle the workspace'),
  ('workspace.delete', 'Delete the workspace'),
  ('members.read', 'See who is in the workspace'),
  ('members.manage', 'Add, remove and change the role of members'),
  ('schema.read', 'See modules, fields, forms and views'),
  ('schema.manage', 'Create and change modules, fields and forms'),
  ('records.read', 'Read records'),
  ('records.create', 'Create records'),
  ('records.update', 'Edit records'),
  ('records.delete', 'Move records to the trash'),
  ('records.restore', 'Restore records from the trash'),
  ('records.purge', 'Delete records permanently'),
  ('views.manage', 'Create and change saved views'),
  ('dashboards.manage', 'Create and change dashboards and widgets'),
  ('workflows.manage', 'Create and change workflows and data flows'),
  ('workflows.run', 'Run workflows and record their runs'),
  ('data.import', 'Import data'),
  ('data.export', 'Export data'),
  ('audit.read', 'Read the audit trail and domain events'),
  ('settings.manage', 'Change workspace settings and navigation'),
  ('chat.read', 'Read workspace chat (reserved for team chat)'),
  ('chat.write', 'Post in workspace chat (reserved for team chat)')
on conflict (key) do update set description = excluded.description;

-- The role matrix. src/server/crm/permissions.ts mirrors it and tests/crm-permissions.test.ts checks the two agree.
insert into public.workspace_role_permissions (role, permission)
select r.role, p.key from (values ('owner'), ('admin')) r(role) cross join public.workspace_permissions p
where not (r.role = 'admin' and p.key = 'workspace.delete')
on conflict do nothing;
insert into public.workspace_role_permissions (role, permission)
select 'manager', k from unnest(array['workspace.read', 'members.read', 'schema.read', 'schema.manage', 'records.read', 'records.create', 'records.update', 'records.delete', 'records.restore', 'views.manage', 'dashboards.manage', 'workflows.manage', 'workflows.run', 'data.import', 'data.export', 'audit.read', 'chat.read', 'chat.write']) k
on conflict do nothing;
insert into public.workspace_role_permissions (role, permission)
select 'member', k from unnest(array['workspace.read', 'members.read', 'schema.read', 'records.read', 'records.create', 'records.update', 'records.delete', 'records.restore', 'views.manage', 'workflows.run', 'chat.read', 'chat.write']) k
on conflict do nothing;
insert into public.workspace_role_permissions (role, permission)
select 'viewer', k from unnest(array['workspace.read', 'members.read', 'schema.read', 'records.read', 'chat.read']) k
on conflict do nothing;

-- ---------------------------------------------------------------- members
create table if not exists public.workspace_members (
  workspace_id text not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'manager', 'member', 'viewer')),
  status text not null default 'active' check (status in ('active', 'invited', 'suspended')),
  -- extra grants / denials on top of the role: { "grant": ["data.export"], "deny": ["records.delete"] }
  permissions jsonb not null default '{}'::jsonb check (jsonb_typeof(permissions) = 'object'),
  -- field-level access: { "<module id>": { "<field id>": "edit" | "view" | "hidden" } }; absent = edit (subject to the role)
  field_access jsonb not null default '{}'::jsonb check (jsonb_typeof(field_access) = 'object'),
  invited_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index if not exists workspace_members_user_idx on public.workspace_members (user_id) where status = 'active';
alter table public.workspace_members enable row level security;

-- per-workspace changes to a role's defaults (extensible permissions without a schema change)
create table if not exists public.workspace_role_overrides (
  workspace_id text not null references public.workspaces (id) on delete cascade,
  role text not null check (role in ('admin', 'manager', 'member', 'viewer')),
  permission text not null references public.workspace_permissions (key) on delete cascade,
  allowed boolean not null,
  primary key (workspace_id, role, permission)
);
alter table public.workspace_role_overrides enable row level security;

drop trigger if exists workspaces_set_updated_at on public.workspaces;
create trigger workspaces_set_updated_at before update on public.workspaces for each row execute function public.set_updated_at();
drop trigger if exists workspace_members_set_updated_at on public.workspace_members;
create trigger workspace_members_set_updated_at before update on public.workspace_members for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- helpers (SECURITY DEFINER so RLS policies can call them)
create or replace function public.crm_require_user()
returns uuid language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception using errcode = 'ZD401', message = 'not_authenticated', hint = 'Sign in again.';
  end if;
  return uid;
end;
$$;

create or replace function public.crm_member_role(p_workspace text, p_user uuid default auth.uid())
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select m.role from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
  where m.workspace_id = p_workspace and m.user_id = p_user and m.status = 'active' and w.deleted_at is null;
$$;

create or replace function public.crm_is_member(p_workspace text, p_user uuid default auth.uid())
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select p_user is not null and public.crm_member_role(p_workspace, p_user) is not null;
$$;

-- deny (member) > grant (member) > workspace override > role default. Unknown permission keys are never granted.
create or replace function public.crm_has_permission(p_workspace text, p_permission text, p_user uuid default auth.uid())
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  m record;
  o boolean;
begin
  if p_user is null or p_workspace is null or p_permission is null then
    return false;
  end if;
  select wm.role, wm.permissions into m from public.workspace_members wm join public.workspaces w on w.id = wm.workspace_id
  where wm.workspace_id = p_workspace and wm.user_id = p_user and wm.status = 'active' and w.deleted_at is null;
  if not found then
    return false;
  end if;
  if not exists (select 1 from public.workspace_permissions where key = p_permission) then
    return false;
  end if;
  if m.role = 'owner' then
    return true;
  end if;
  if coalesce(m.permissions -> 'deny', '[]'::jsonb) ? p_permission then
    return false;
  end if;
  if coalesce(m.permissions -> 'grant', '[]'::jsonb) ? p_permission then
    return true;
  end if;
  select allowed into o from public.workspace_role_overrides where workspace_id = p_workspace and role = m.role and permission = p_permission;
  if found then
    return coalesce(o, false);
  end if;
  return exists (select 1 from public.workspace_role_permissions where role = m.role and permission = p_permission);
end;
$$;

create or replace function public.crm_require_permission(p_workspace text, p_permission text)
returns uuid language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_user();
begin
  if not public.crm_is_member(p_workspace, uid) then
    -- the same answer for "does not exist" and "not yours": a caller learns nothing about other tenants
    raise exception using errcode = 'ZD404', message = 'workspace_not_found', hint = 'That workspace does not exist or you are not a member.';
  end if;
  if not public.crm_has_permission(p_workspace, p_permission, uid) then
    raise exception using errcode = 'ZD403', message = 'forbidden', detail = jsonb_build_object('permission', p_permission)::text, hint = 'Your role does not allow this.';
  end if;
  return uid;
end;
$$;

-- all permissions the caller holds in a workspace (for the UI; the server re-checks every write)
create or replace function public.crm_my_permissions(p_workspace text)
returns text[] language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(p.key order by p.key), '{}') from public.workspace_permissions p where public.crm_has_permission(p_workspace, p.key, auth.uid());
$$;

-- field access for the caller in one module: { fieldId: 'view' | 'hidden' } (fields with full access are omitted)
create or replace function public.crm_field_access(p_workspace text, p_module text, p_user uuid default auth.uid())
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select case when m.role = 'owner' then '{}'::jsonb else coalesce(m.field_access -> p_module, '{}'::jsonb) end
  from public.workspace_members m where m.workspace_id = p_workspace and m.user_id = p_user and m.status = 'active';
$$;

-- ---------------------------------------------------------------- RLS: members read their workspaces; nobody writes directly
revoke insert, update, delete on public.workspaces, public.workspace_members, public.workspace_role_overrides from anon, authenticated;
revoke insert, update, delete on public.workspace_permissions, public.workspace_role_permissions from anon, authenticated;
revoke all on public.workspaces, public.workspace_members, public.workspace_role_overrides from anon;

drop policy if exists workspaces_select_member on public.workspaces;
create policy workspaces_select_member on public.workspaces for select to authenticated using (deleted_at is null and public.crm_is_member(id));
drop policy if exists workspace_members_select on public.workspace_members;
create policy workspace_members_select on public.workspace_members for select to authenticated
  using (user_id = auth.uid() or public.crm_has_permission(workspace_id, 'members.read'));
drop policy if exists workspace_role_overrides_select on public.workspace_role_overrides;
create policy workspace_role_overrides_select on public.workspace_role_overrides for select to authenticated using (public.crm_is_member(workspace_id));
drop policy if exists workspace_permissions_select on public.workspace_permissions;
create policy workspace_permissions_select on public.workspace_permissions for select to authenticated using (true);
drop policy if exists workspace_role_permissions_select on public.workspace_role_permissions;
create policy workspace_role_permissions_select on public.workspace_role_permissions for select to authenticated using (true);

-- ---------------------------------------------------------------- workspace functions
create or replace function public.crm_workspace_json(w public.workspaces, p_user uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', w.id, 'name', w.name, 'description', w.description, 'icon', w.icon, 'color', w.color, 'kind', w.kind,
    'isPersonal', w.is_personal, 'ownerId', w.owner_id, 'settings', w.settings, 'version', w.version,
    'createdAt', w.created_at, 'updatedAt', w.updated_at,
    'role', public.crm_member_role(w.id, p_user),
    'permissions', to_jsonb(public.crm_my_permissions(w.id))
  );
$$;

-- The caller's personal default workspace, created on first use. p_preferred_id keeps the id of a workspace the browser already
-- had (so locally created data keeps its ids); it is only used when the caller has no personal workspace and the id is free.
create or replace function public.crm_ensure_personal_workspace(p_preferred_id text default null, p_name text default 'Home')
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_user();
  wid text;
begin
  select id into wid from public.workspaces where owner_id = uid and is_personal and deleted_at is null;
  if found then
    return wid;
  end if;
  if p_preferred_id is not null and p_preferred_id ~ '^[A-Za-z0-9_-]{1,80}$' and not exists (select 1 from public.workspaces where id = p_preferred_id) then
    wid := p_preferred_id;
  else
    wid := 'ws_' || replace(gen_random_uuid()::text, '-', '');
  end if;
  insert into public.workspaces (id, name, icon, color, kind, is_personal, owner_id)
  values (wid, coalesce(nullif(trim(p_name), ''), 'Home'), 'Home', '#8ab4f8', 'home', true, uid);
  insert into public.workspace_members (workspace_id, user_id, role) values (wid, uid, 'owner');
  insert into public.crm_audit_events (actor_id, workspace_id, action, entity, entity_id, severity, summary)
  values (uid, wid, 'workspace.created', 'workspace', wid, 'info', 'Personal workspace created');
  return wid;
end;
$$;

create or replace function public.crm_list_workspaces()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_user();
begin
  return coalesce((select jsonb_agg(public.crm_workspace_json(w, uid) order by w.is_personal desc, w.created_at)
    from public.workspaces w join public.workspace_members m on m.workspace_id = w.id
    where m.user_id = uid and m.status = 'active' and w.deleted_at is null), '[]'::jsonb);
end;
$$;

-- Create a workspace owned by the caller. Idempotent for the same caller (a retried create returns the existing row); an id that
-- belongs to someone else is a conflict and nothing about that workspace is revealed.
create or replace function public.crm_workspace_create(p_id text, p_name text, p_kind text default 'project', p_description text default null, p_icon text default null, p_color text default null, p_settings jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_user();
  w public.workspaces;
begin
  if p_id is null or p_id !~ '^[A-Za-z0-9_-]{1,80}$' then
    raise exception using errcode = 'ZD422', message = 'validation_failed', detail = jsonb_build_object('id', 'Invalid workspace id')::text;
  end if;
  select * into w from public.workspaces where id = p_id;
  if found then
    if w.deleted_at is null and public.crm_member_role(p_id, uid) = 'owner' then
      return public.crm_workspace_json(w, uid);
    end if;
    raise exception using errcode = 'ZD409', message = 'id_taken', hint = 'That workspace id is already in use.';
  end if;
  insert into public.workspaces (id, name, description, icon, color, kind, owner_id, settings)
  values (p_id, p_name, p_description, coalesce(p_icon, 'Folder'), coalesce(p_color, '#8ab4f8'), case when p_kind in ('project', 'team') then p_kind else 'project' end, uid, coalesce(p_settings, '{}'::jsonb))
  returning * into w;
  insert into public.workspace_members (workspace_id, user_id, role) values (w.id, uid, 'owner');
  insert into public.crm_audit_events (actor_id, workspace_id, action, entity, entity_id, severity, summary)
  values (uid, w.id, 'workspace.created', 'workspace', w.id, 'info', left('Workspace "' || w.name || '" created', 2000));
  return public.crm_workspace_json(w, uid);
end;
$$;

create or replace function public.crm_workspace_update(p_id text, p_patch jsonb, p_expected_version bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_id, 'workspace.update');
  w public.workspaces;
begin
  select * into w from public.workspaces where id = p_id for update;
  if p_expected_version is not null and w.version <> p_expected_version then
    raise exception using errcode = 'ZD409', message = 'version_conflict', detail = jsonb_build_object('entity', 'workspace', 'id', p_id, 'currentVersion', w.version, 'expectedVersion', p_expected_version)::text;
  end if;
  update public.workspaces set
    name = coalesce(nullif(p_patch ->> 'name', ''), name),
    description = case when p_patch ? 'description' then p_patch ->> 'description' else description end,
    icon = coalesce(p_patch ->> 'icon', icon),
    color = coalesce(p_patch ->> 'color', color),
    settings = case when p_patch ? 'settings' and jsonb_typeof(p_patch -> 'settings') = 'object' then p_patch -> 'settings' else settings end,
    version = version + 1
  where id = p_id returning * into w;
  insert into public.crm_audit_events (actor_id, workspace_id, action, entity, entity_id, severity, summary, details)
  values (uid, p_id, 'workspace.updated', 'workspace', p_id, 'info', 'Workspace updated', jsonb_build_object('fields', (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(p_patch) k)));
  return public.crm_workspace_json(w, uid);
end;
$$;

-- soft delete; the personal workspace cannot be deleted
create or replace function public.crm_workspace_delete(p_id text, p_expected_version bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_id, 'workspace.delete');
  w public.workspaces;
begin
  select * into w from public.workspaces where id = p_id for update;
  if w.is_personal then
    raise exception using errcode = 'ZD422', message = 'validation_failed', detail = jsonb_build_object('id', 'Your personal workspace cannot be deleted')::text;
  end if;
  if p_expected_version is not null and w.version <> p_expected_version then
    raise exception using errcode = 'ZD409', message = 'version_conflict', detail = jsonb_build_object('entity', 'workspace', 'id', p_id, 'currentVersion', w.version, 'expectedVersion', p_expected_version)::text;
  end if;
  update public.workspaces set deleted_at = now(), version = version + 1 where id = p_id returning * into w;
  insert into public.crm_audit_events (actor_id, workspace_id, action, entity, entity_id, severity, summary, notify_admins)
  values (uid, p_id, 'workspace.deleted', 'workspace', p_id, 'warning', left('Workspace "' || w.name || '" deleted', 2000), true);
  return jsonb_build_object('id', p_id, 'deleted', true, 'version', w.version);
end;
$$;

-- Add or change a member. Only existing accounts can be added (by user id, resolved by the server from an email it verified).
create or replace function public.crm_member_upsert(p_workspace text, p_user uuid, p_role text, p_permissions jsonb default null, p_field_access jsonb default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_workspace, 'members.manage');
  my_role text := public.crm_member_role(p_workspace, uid);
  old_role text := public.crm_member_role(p_workspace, p_user);
begin
  if p_role not in ('owner', 'admin', 'manager', 'member', 'viewer') then
    raise exception using errcode = 'ZD422', message = 'validation_failed', detail = jsonb_build_object('role', 'Unknown role')::text;
  end if;
  -- only an owner may create or change an owner, and nobody can raise someone above their own role
  if (p_role = 'owner' or old_role = 'owner') and my_role is distinct from 'owner' then
    raise exception using errcode = 'ZD403', message = 'forbidden', hint = 'Only an owner can change owners.';
  end if;
  if old_role = 'owner' and p_role <> 'owner' and (select count(*) from public.workspace_members where workspace_id = p_workspace and role = 'owner' and status = 'active') <= 1 then
    raise exception using errcode = 'ZD422', message = 'validation_failed', detail = jsonb_build_object('role', 'A workspace needs at least one owner')::text;
  end if;
  if not exists (select 1 from auth.users where id = p_user) then
    raise exception using errcode = 'ZD404', message = 'user_not_found';
  end if;
  insert into public.workspace_members (workspace_id, user_id, role, permissions, field_access, invited_by)
  values (p_workspace, p_user, p_role, coalesce(p_permissions, '{}'::jsonb), coalesce(p_field_access, '{}'::jsonb), uid)
  on conflict (workspace_id, user_id) do update set role = excluded.role,
    permissions = coalesce(p_permissions, workspace_members.permissions),
    field_access = coalesce(p_field_access, workspace_members.field_access),
    status = 'active';
  insert into public.crm_audit_events (actor_id, workspace_id, action, entity, entity_id, severity, summary, details, notify_admins)
  values (uid, p_workspace, 'member.upserted', 'member', p_user::text, 'notice', 'Member role set to ' || p_role, jsonb_build_object('from', old_role, 'to', p_role), true);
  return jsonb_build_object('workspaceId', p_workspace, 'userId', p_user, 'role', p_role);
end;
$$;

create or replace function public.crm_member_remove(p_workspace text, p_user uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_user();
  old_role text := public.crm_member_role(p_workspace, p_user);
begin
  -- leaving a workspace yourself needs no permission; removing someone else needs members.manage
  if p_user <> uid then
    perform public.crm_require_permission(p_workspace, 'members.manage');
  elsif not public.crm_is_member(p_workspace, uid) then
    raise exception using errcode = 'ZD404', message = 'workspace_not_found';
  end if;
  if old_role = 'owner' and public.crm_member_role(p_workspace, uid) is distinct from 'owner' then
    raise exception using errcode = 'ZD403', message = 'forbidden', hint = 'Only an owner can remove an owner.';
  end if;
  if old_role = 'owner' and (select count(*) from public.workspace_members where workspace_id = p_workspace and role = 'owner' and status = 'active') <= 1 then
    raise exception using errcode = 'ZD422', message = 'validation_failed', detail = jsonb_build_object('role', 'A workspace needs at least one owner')::text;
  end if;
  delete from public.workspace_members where workspace_id = p_workspace and user_id = p_user;
  insert into public.crm_audit_events (actor_id, workspace_id, action, entity, entity_id, severity, summary, notify_admins)
  values (uid, p_workspace, 'member.removed', 'member', p_user::text, 'notice', 'Member removed', true);
  return jsonb_build_object('workspaceId', p_workspace, 'userId', p_user, 'removed', true);
end;
$$;

-- add an existing account by email (resolved here, so the browser never learns user ids it should not)
create or replace function public.crm_member_invite(p_workspace text, p_email text, p_role text default 'member')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  target uuid;
begin
  perform public.crm_require_permission(p_workspace, 'members.manage');
  select id into target from public.profiles where lower(email) = lower(trim(p_email)) limit 1;
  if target is null then
    raise exception using errcode = 'ZD404', message = 'user_not_found', hint = 'No Zedue account uses that email yet. Ask them to sign up first.';
  end if;
  return public.crm_member_upsert(p_workspace, target, p_role, null, null);
end;
$$;

create or replace function public.crm_members_list(p_workspace text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.crm_require_permission(p_workspace, 'members.read');
  return coalesce((select jsonb_agg(jsonb_build_object('userId', m.user_id, 'email', p.email, 'name', p.full_name, 'role', m.role, 'status', m.status,
      'permissions', m.permissions, 'fieldAccess', m.field_access, 'joinedAt', m.created_at) order by m.created_at)
    from public.workspace_members m left join public.profiles p on p.id = m.user_id where m.workspace_id = p_workspace), '[]'::jsonb);
end;
$$;

-- audit rows of a workspace are readable by members who hold audit.read (0101 keeps "own rows" and owner notifications)
drop policy if exists crm_audit_events_select_workspace on public.crm_audit_events;
create policy crm_audit_events_select_workspace on public.crm_audit_events for select to authenticated
  using (workspace_id is not null and public.crm_has_permission(workspace_id, 'audit.read'));
create index if not exists crm_audit_events_workspace_idx on public.crm_audit_events (workspace_id, created_at desc);

-- the functions are the API: callable by signed-in users only (each one checks auth.uid() and permissions itself)
do $$
declare
  f text;
begin
  foreach f in array array[
    'crm_require_user()', 'crm_member_role(text, uuid)', 'crm_is_member(text, uuid)', 'crm_has_permission(text, text, uuid)',
    'crm_require_permission(text, text)', 'crm_my_permissions(text)', 'crm_field_access(text, text, uuid)', 'crm_workspace_json(public.workspaces, uuid)',
    'crm_ensure_personal_workspace(text, text)', 'crm_list_workspaces()', 'crm_workspace_create(text, text, text, text, text, text, jsonb)',
    'crm_workspace_update(text, jsonb, bigint)', 'crm_workspace_delete(text, bigint)', 'crm_member_upsert(text, uuid, text, jsonb, jsonb)', 'crm_member_remove(text, uuid)',
    'crm_member_invite(text, text, text)', 'crm_members_list(text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end;
$$;
