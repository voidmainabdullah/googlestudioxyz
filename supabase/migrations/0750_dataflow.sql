-- Zedue 0750: field-level Data Flow engine storage (src/engine/dataflow, src/server/dataflow).
-- Flow definitions keyed by stable object/field ids, an immutable version history (undo / restore), idempotency claims and
-- per-(flow, record) version watermarks (duplicate and out-of-order protection), run logs with retry / dead-letter state, and
-- schema snapshots taken before a structural change (field deletion undo). Additive, idempotent and non-destructive.
-- Requires 0450 (workspaces, crm_has_permission, crm_require_permission) and 0500 (crm_audit, outbox).
--
-- Same model as 0500: API roles get no table privileges; every read and write goes through the SECURITY DEFINER functions
-- below, which take the actor from auth.uid() and check membership + permission. RLS select policies stay as a second layer.
-- Flows are always saved DISABLED; only crm_dataflow_set_enabled turns one on, and editing a flow turns it off again.

-- ---------------------------------------------------------------- tables
create table if not exists public.crm_dataflows (
  workspace_id text not null references public.workspaces (id) on delete cascade,
  id text not null check (id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  name text not null check (length(name) between 1 and 200),
  -- source, target, path, trigger, conditions, value, null handling, conflict policy, ... (validated by the server engine)
  def jsonb not null check (jsonb_typeof(def) = 'object' and def ? 'source' and def ? 'target' and pg_column_size(def) <= 131072),
  source_object text generated always as (def #>> '{source,objectId}') stored,
  target_object text generated always as (def #>> '{target,objectId}') stored,
  version bigint not null default 1 check (version >= 1),
  enabled boolean not null default false,
  activated_by uuid,
  activated_at timestamptz,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (workspace_id, id)
);
create index if not exists crm_dataflows_active_idx on public.crm_dataflows (workspace_id, source_object) where enabled and deleted_at is null;
alter table public.crm_dataflows enable row level security;

create table if not exists public.crm_dataflow_versions (
  workspace_id text not null,
  flow_id text not null,
  version bigint not null,
  name text not null,
  def jsonb not null,
  op text not null check (op in ('create', 'update', 'restore')),
  restored_from bigint,
  actor_id uuid,
  created_at timestamptz not null default now(),
  primary key (workspace_id, flow_id, version),
  foreign key (workspace_id, flow_id) references public.crm_dataflows (workspace_id, id) on delete cascade
);
alter table public.crm_dataflow_versions enable row level security;
drop trigger if exists crm_dataflow_versions_append_only on public.crm_dataflow_versions;
create trigger crm_dataflow_versions_append_only before update or delete on public.crm_dataflow_versions for each row execute function public.genius_append_only();

-- one row per (flow version, source record version): a redelivered or doubled event finds its key and is skipped
create table if not exists public.crm_dataflow_claims (
  workspace_id text not null references public.workspaces (id) on delete cascade,
  idempotency_key text not null check (length(idempotency_key) <= 400),
  flow_id text not null,
  flow_version bigint not null,
  source_record_id text not null,
  source_version bigint not null,
  event_id text not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, idempotency_key)
);
create index if not exists crm_dataflow_claims_age_idx on public.crm_dataflow_claims (created_at);
alter table public.crm_dataflow_claims enable row level security;

-- highest source record version processed per flow: an older event arriving later is out of order and skipped
create table if not exists public.crm_dataflow_watermarks (
  workspace_id text not null references public.workspaces (id) on delete cascade,
  flow_id text not null,
  source_record_id text not null,
  source_version bigint not null,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, flow_id, source_record_id)
);
alter table public.crm_dataflow_watermarks enable row level security;

create table if not exists public.crm_dataflow_runs (
  id text primary key check (id ~ '^[A-Za-z0-9_.:-]{1,80}$'),
  workspace_id text not null references public.workspaces (id) on delete cascade,
  flow_id text not null,
  flow_version bigint not null,
  event_id text not null,
  idempotency_key text not null,
  source_record_id text not null,
  source_version bigint not null,
  status text not null check (status in ('applied', 'noop', 'skipped', 'retry', 'retried', 'dead_letter', 'dry_run')),
  reason text check (length(reason) <= 120),
  error text check (length(error) <= 1000),
  depth integer not null default 0,
  attempts integer not null default 1,
  next_attempt_at timestamptz,
  dry_run boolean not null default false,
  retry_of text,
  changes jsonb not null default '[]'::jsonb check (jsonb_typeof(changes) = 'array' and pg_column_size(changes) <= 262144),
  started_at timestamptz not null default now(),
  finished_at timestamptz not null default now()
);
create index if not exists crm_dataflow_runs_flow_idx on public.crm_dataflow_runs (workspace_id, flow_id, finished_at desc);
create index if not exists crm_dataflow_runs_retry_idx on public.crm_dataflow_runs (next_attempt_at) where status = 'retry';
alter table public.crm_dataflow_runs enable row level security;

-- the module exactly as it was before a structural change, so the change can be undone (record data is never removed:
-- a deleted field only gets crm_fields.deleted_at, and re-adding it from the snapshot brings its values back)
create table if not exists public.crm_schema_snapshots (
  id uuid primary key default gen_random_uuid(),
  workspace_id text not null references public.workspaces (id) on delete cascade,
  module_id text not null,
  module_version bigint not null,
  module jsonb not null check (jsonb_typeof(module) = 'object' and pg_column_size(module) <= 524288),
  change jsonb not null default '{}'::jsonb check (jsonb_typeof(change) = 'object'),
  actor_id uuid,
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  undone_by uuid
);
create index if not exists crm_schema_snapshots_ws_idx on public.crm_schema_snapshots (workspace_id, created_at desc);
alter table public.crm_schema_snapshots enable row level security;

revoke all on public.crm_dataflows, public.crm_dataflow_versions, public.crm_dataflow_claims, public.crm_dataflow_watermarks,
  public.crm_dataflow_runs, public.crm_schema_snapshots from anon, authenticated;

drop policy if exists crm_dataflows_select on public.crm_dataflows;
create policy crm_dataflows_select on public.crm_dataflows for select to authenticated using (public.crm_has_permission(workspace_id, 'schema.read'));
drop policy if exists crm_dataflow_versions_select on public.crm_dataflow_versions;
create policy crm_dataflow_versions_select on public.crm_dataflow_versions for select to authenticated using (public.crm_has_permission(workspace_id, 'schema.read'));
drop policy if exists crm_dataflow_runs_select on public.crm_dataflow_runs;
create policy crm_dataflow_runs_select on public.crm_dataflow_runs for select to authenticated using (public.crm_has_permission(workspace_id, 'audit.read'));
drop policy if exists crm_schema_snapshots_select on public.crm_schema_snapshots;
create policy crm_schema_snapshots_select on public.crm_schema_snapshots for select to authenticated using (public.crm_has_permission(workspace_id, 'schema.read'));
-- claims and watermarks: no policy at all (service role only)

-- ---------------------------------------------------------------- JSON shape
create or replace function public.crm_dataflow_json(f public.crm_dataflows)
returns jsonb language sql immutable as $$
  select (f.def - array['id', 'workspaceId', 'name', 'version', 'enabled', 'activatedBy']) || jsonb_build_object('id', f.id, 'workspaceId', f.workspace_id, 'name', f.name, 'version', f.version,
    'enabled', f.enabled, 'activatedBy', f.activated_by, 'activatedAt', f.activated_at, 'createdAt', f.created_at, 'updatedAt', f.updated_at, 'deletedAt', f.deleted_at);
$$;

create or replace function public.crm_dataflow_clean(p_flow jsonb)
returns jsonb language sql immutable as $$
  select p_flow - array['id', 'workspaceId', 'name', 'version', 'enabled', 'activatedBy', 'activatedAt', 'createdAt', 'updatedAt', 'deletedAt'];
$$;

-- ---------------------------------------------------------------- API for signed-in members
create or replace function public.crm_dataflow_list(p_workspace text, p_include_deleted boolean default false)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.crm_require_permission(p_workspace, 'schema.read');
  return coalesce((select jsonb_agg(public.crm_dataflow_json(f) order by f.name, f.id) from public.crm_dataflows f
    where f.workspace_id = p_workspace and (p_include_deleted or f.deleted_at is null)), '[]'::jsonb);
end;
$$;

create or replace function public.crm_dataflow_get(p_workspace text, p_id text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  f public.crm_dataflows;
begin
  perform public.crm_require_permission(p_workspace, 'schema.read');
  select * into f from public.crm_dataflows where workspace_id = p_workspace and id = p_id;
  if not found then return null; end if;
  return public.crm_dataflow_json(f);
end;
$$;

-- create or edit. A new flow starts at version 1 and disabled; an edit bumps the version, records it, and DISABLES the flow
-- (a changed automation must be activated again on purpose). Saving the same definition again changes nothing.
create or replace function public.crm_dataflow_save(p_workspace text, p_flow jsonb, p_expected_version bigint default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_workspace, 'workflows.manage');
  fid text := p_flow ->> 'id';
  fname text := coalesce(trim(p_flow ->> 'name'), '');
  new_def jsonb := public.crm_dataflow_clean(p_flow);
  old public.crm_dataflows;
  f public.crm_dataflows;
begin
  if fid is null or fid !~ '^[A-Za-z0-9_.:-]{1,160}$' then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('id', 'Invalid data flow id'));
  end if;
  if fname = '' or length(fname) > 200 then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('name', 'A data flow needs a name'));
  end if;
  if not (new_def ? 'source' and new_def ? 'target') then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('def', 'A data flow needs a source and a target field'));
  end if;
  select * into old from public.crm_dataflows where workspace_id = p_workspace and id = fid for update;
  if not found then
    if p_expected_version is not null then
      perform public.crm_raise('ZD404', 'not_found', jsonb_build_object('kind', 'dataflow', 'id', fid));
    end if;
    insert into public.crm_dataflows (workspace_id, id, name, def, created_by, updated_by) values (p_workspace, fid, fname, new_def, uid, uid) returning * into f;
    insert into public.crm_dataflow_versions (workspace_id, flow_id, version, name, def, op, actor_id) values (p_workspace, fid, 1, fname, new_def, 'create', uid);
    perform public.crm_audit(uid, p_workspace, 'dataflow.created', 'dataflow', fid, f.source_object, 'notice', left('Data flow "' || fname || '" created (disabled)', 2000));
    return public.crm_dataflow_json(f);
  end if;
  if old.deleted_at is null and old.def = new_def and old.name = fname then
    return public.crm_dataflow_json(old);
  end if;
  if p_expected_version is null or old.version <> p_expected_version then
    perform public.crm_raise('ZD409', 'version_conflict', jsonb_build_object('entity', 'dataflow', 'id', fid, 'currentVersion', old.version, 'expectedVersion', p_expected_version), 'Someone else changed this data flow. Reload it and try again.');
  end if;
  update public.crm_dataflows set name = fname, def = new_def, version = version + 1, enabled = false, activated_by = null, activated_at = null,
    updated_by = uid, updated_at = now(), deleted_at = null
  where workspace_id = p_workspace and id = fid returning * into f;
  insert into public.crm_dataflow_versions (workspace_id, flow_id, version, name, def, op, actor_id) values (p_workspace, fid, f.version, fname, new_def, 'update', uid);
  perform public.crm_audit(uid, p_workspace, 'dataflow.updated', 'dataflow', fid, f.source_object, 'notice', left('Data flow "' || fname || '" changed to version ' || f.version || (case when old.enabled then ' and disabled until activated again' else '' end), 2000));
  return public.crm_dataflow_json(f);
end;
$$;

-- the ONLY way a flow becomes active. The activator's authority is what the flow later runs with (re-checked on every run).
create or replace function public.crm_dataflow_set_enabled(p_workspace text, p_id text, p_enabled boolean, p_expected_version bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_workspace, 'workflows.manage');
  old public.crm_dataflows;
  f public.crm_dataflows;
begin
  select * into old from public.crm_dataflows where workspace_id = p_workspace and id = p_id and deleted_at is null for update;
  if not found then
    perform public.crm_raise('ZD404', 'not_found', jsonb_build_object('kind', 'dataflow', 'id', p_id));
  end if;
  if old.version <> p_expected_version then
    perform public.crm_raise('ZD409', 'version_conflict', jsonb_build_object('entity', 'dataflow', 'id', p_id, 'currentVersion', old.version, 'expectedVersion', p_expected_version), 'This data flow changed after you reviewed it. Review it again first.');
  end if;
  if p_enabled and not public.crm_has_permission(p_workspace, 'records.update') then
    perform public.crm_raise('ZD403', 'forbidden', jsonb_build_object('permission', 'records.update'), 'A data flow runs with your authority, and you cannot change records here.');
  end if;
  if old.enabled = p_enabled then
    return public.crm_dataflow_json(old);
  end if;
  update public.crm_dataflows set enabled = p_enabled, activated_by = case when p_enabled then uid end, activated_at = case when p_enabled then now() end, updated_by = uid, updated_at = now()
  where workspace_id = p_workspace and id = p_id returning * into f;
  perform public.crm_audit(uid, p_workspace, case when p_enabled then 'dataflow.activated' else 'dataflow.deactivated' end, 'dataflow', p_id, f.source_object, case when p_enabled then 'warning' else 'notice' end,
    left('Data flow "' || f.name || '" ' || case when p_enabled then 'activated (version ' || f.version || ')' else 'deactivated' end, 2000), '{}'::jsonb, p_enabled);
  return public.crm_dataflow_json(f);
end;
$$;

create or replace function public.crm_dataflow_versions_list(p_workspace text, p_id text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.crm_require_permission(p_workspace, 'schema.read');
  return coalesce((select jsonb_agg(jsonb_build_object('version', v.version, 'name', v.name, 'def', v.def, 'op', v.op, 'restoredFrom', v.restored_from, 'actorId', v.actor_id, 'at', v.created_at) order by v.version desc)
    from public.crm_dataflow_versions v where v.workspace_id = p_workspace and v.flow_id = p_id), '[]'::jsonb);
end;
$$;

-- undo / restore: an earlier version becomes a NEW version (history is never rewritten), disabled until activated again
create or replace function public.crm_dataflow_restore(p_workspace text, p_id text, p_version bigint, p_expected_version bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_workspace, 'workflows.manage');
  old public.crm_dataflows;
  v public.crm_dataflow_versions;
  f public.crm_dataflows;
begin
  select * into old from public.crm_dataflows where workspace_id = p_workspace and id = p_id for update;
  if not found then
    perform public.crm_raise('ZD404', 'not_found', jsonb_build_object('kind', 'dataflow', 'id', p_id));
  end if;
  if old.version <> p_expected_version then
    perform public.crm_raise('ZD409', 'version_conflict', jsonb_build_object('entity', 'dataflow', 'id', p_id, 'currentVersion', old.version, 'expectedVersion', p_expected_version));
  end if;
  select * into v from public.crm_dataflow_versions where workspace_id = p_workspace and flow_id = p_id and version = p_version;
  if not found then
    perform public.crm_raise('ZD404', 'not_found', jsonb_build_object('kind', 'dataflow_version', 'id', p_id, 'version', p_version));
  end if;
  update public.crm_dataflows set name = v.name, def = v.def, version = version + 1, enabled = false, activated_by = null, activated_at = null, updated_by = uid, updated_at = now(), deleted_at = null
  where workspace_id = p_workspace and id = p_id returning * into f;
  insert into public.crm_dataflow_versions (workspace_id, flow_id, version, name, def, op, restored_from, actor_id) values (p_workspace, p_id, f.version, v.name, v.def, 'restore', p_version, uid);
  perform public.crm_audit(uid, p_workspace, 'dataflow.restored', 'dataflow', p_id, f.source_object, 'notice', left('Data flow "' || f.name || '" restored from version ' || p_version || ' as version ' || f.version || ' (disabled)', 2000));
  return public.crm_dataflow_json(f);
end;
$$;

-- soft delete (recoverable with crm_dataflow_restore)
create or replace function public.crm_dataflow_delete(p_workspace text, p_id text, p_expected_version bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_workspace, 'workflows.manage');
  old public.crm_dataflows;
  f public.crm_dataflows;
begin
  select * into old from public.crm_dataflows where workspace_id = p_workspace and id = p_id for update;
  if not found then
    perform public.crm_raise('ZD404', 'not_found', jsonb_build_object('kind', 'dataflow', 'id', p_id));
  end if;
  if old.deleted_at is not null then return public.crm_dataflow_json(old); end if;
  if old.version <> p_expected_version then
    perform public.crm_raise('ZD409', 'version_conflict', jsonb_build_object('entity', 'dataflow', 'id', p_id, 'currentVersion', old.version, 'expectedVersion', p_expected_version));
  end if;
  update public.crm_dataflows set deleted_at = now(), enabled = false, activated_by = null, activated_at = null, updated_by = uid, updated_at = now()
  where workspace_id = p_workspace and id = p_id returning * into f;
  perform public.crm_audit(uid, p_workspace, 'dataflow.deleted', 'dataflow', p_id, f.source_object, 'notice', left('Data flow "' || f.name || '" deleted', 2000));
  return public.crm_dataflow_json(f);
end;
$$;

create or replace function public.crm_dataflow_runs_list(p_workspace text, p_flow text default null, p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.crm_require_permission(p_workspace, 'audit.read');
  return coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'workspaceId', r.workspace_id, 'flowId', r.flow_id, 'flowVersion', r.flow_version, 'eventId', r.event_id, 'idempotencyKey', r.idempotency_key,
      'sourceRecordId', r.source_record_id, 'sourceVersion', r.source_version, 'status', r.status, 'reason', r.reason, 'error', r.error, 'depth', r.depth, 'attempts', r.attempts,
      'nextAttemptAt', r.next_attempt_at, 'dryRun', r.dry_run, 'retryOf', r.retry_of, 'changes', r.changes, 'startedAt', r.started_at, 'finishedAt', r.finished_at) order by r.finished_at desc)
    from (select * from public.crm_dataflow_runs where workspace_id = p_workspace and (p_flow is null or flow_id = p_flow) order by finished_at desc limit least(greatest(p_limit, 1), 500)) r), '[]'::jsonb);
end;
$$;

create or replace function public.crm_schema_snapshot_save(p_workspace text, p_module_id text, p_module jsonb, p_change jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_workspace, 'schema.manage');
  sid uuid;
begin
  if not exists (select 1 from public.crm_modules where workspace_id = p_workspace and id = p_module_id) then
    perform public.crm_raise('ZD404', 'module_not_found', jsonb_build_object('moduleId', p_module_id));
  end if;
  insert into public.crm_schema_snapshots (workspace_id, module_id, module_version, module, change, actor_id)
  values (p_workspace, p_module_id, coalesce((p_module ->> 'version')::bigint, 1), p_module, coalesce(p_change, '{}'::jsonb), uid) returning id into sid;
  return sid;
end;
$$;

create or replace function public.crm_schema_snapshot_get(p_workspace text, p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.crm_require_permission(p_workspace, 'schema.read');
  return (select jsonb_build_object('id', s.id, 'moduleId', s.module_id, 'moduleVersion', s.module_version, 'module', s.module, 'change', s.change, 'actorId', s.actor_id, 'at', s.created_at, 'undoneAt', s.undone_at)
    from public.crm_schema_snapshots s where s.workspace_id = p_workspace and s.id = p_id);
end;
$$;

create or replace function public.crm_schema_snapshot_list(p_workspace text, p_limit integer default 20)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.crm_require_permission(p_workspace, 'schema.read');
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'moduleId', s.module_id, 'moduleVersion', s.module_version, 'change', s.change, 'actorId', s.actor_id, 'at', s.created_at, 'undoneAt', s.undone_at) order by s.created_at desc)
    from (select * from public.crm_schema_snapshots where workspace_id = p_workspace order by created_at desc limit least(greatest(p_limit, 1), 100)) s), '[]'::jsonb);
end;
$$;

create or replace function public.crm_schema_snapshot_mark_undone(p_workspace text, p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_workspace, 'schema.manage');
  s public.crm_schema_snapshots;
begin
  update public.crm_schema_snapshots set undone_at = now(), undone_by = uid where workspace_id = p_workspace and id = p_id and undone_at is null returning * into s;
  if not found then
    perform public.crm_raise('ZD409', 'already_undone', jsonb_build_object('id', p_id), 'That change was already undone or does not exist.');
  end if;
  perform public.crm_audit(uid, p_workspace, 'schema.change_undone', 'module', s.module_id, s.module_id, 'notice', left('Structural change undone: ' || coalesce(s.change ->> 'op', 'change'), 2000), s.change);
  return jsonb_build_object('id', s.id, 'undoneAt', s.undone_at);
end;
$$;

-- ---------------------------------------------------------------- engine (service role only)
create or replace function public.crm_dataflow_active(p_workspace text)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(public.crm_dataflow_json(f) order by f.id), '[]'::jsonb) from public.crm_dataflows f
  where f.workspace_id = p_workspace and f.enabled and f.deleted_at is null;
$$;

-- 'duplicate' when this key was claimed before, 'stale' when a newer source version was already processed, else 'new'
create or replace function public.crm_dataflow_claim(p_workspace text, p_key text, p_flow text, p_flow_version bigint, p_record text, p_version bigint, p_event text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  seen bigint;
begin
  if exists (select 1 from public.crm_dataflow_claims where workspace_id = p_workspace and idempotency_key = p_key) then
    return 'duplicate';
  end if;
  select source_version into seen from public.crm_dataflow_watermarks where workspace_id = p_workspace and flow_id = p_flow and source_record_id = p_record for update;
  if found and p_version < seen then
    return 'stale';
  end if;
  insert into public.crm_dataflow_claims (workspace_id, idempotency_key, flow_id, flow_version, source_record_id, source_version, event_id)
  values (p_workspace, p_key, p_flow, p_flow_version, p_record, p_version, p_event) on conflict do nothing;
  if not found then
    return 'duplicate';
  end if;
  insert into public.crm_dataflow_watermarks (workspace_id, flow_id, source_record_id, source_version) values (p_workspace, p_flow, p_record, p_version)
  on conflict (workspace_id, flow_id, source_record_id) do update set source_version = greatest(public.crm_dataflow_watermarks.source_version, excluded.source_version), updated_at = now();
  return 'new';
end;
$$;

create or replace function public.crm_dataflow_log_run(p_run jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.crm_dataflow_runs (id, workspace_id, flow_id, flow_version, event_id, idempotency_key, source_record_id, source_version, status, reason, error, depth, attempts,
    next_attempt_at, dry_run, retry_of, changes, started_at, finished_at)
  values (p_run ->> 'id', p_run ->> 'workspaceId', p_run ->> 'flowId', (p_run ->> 'flowVersion')::bigint, p_run ->> 'eventId', p_run ->> 'idempotencyKey', p_run ->> 'sourceRecordId',
    (p_run ->> 'sourceVersion')::bigint, p_run ->> 'status', left(p_run ->> 'reason', 120), left(p_run ->> 'error', 1000), coalesce((p_run ->> 'depth')::integer, 0), coalesce((p_run ->> 'attempts')::integer, 1),
    (p_run ->> 'nextAttemptAt')::timestamptz, coalesce((p_run ->> 'dryRun')::boolean, false), p_run ->> 'retryOf', coalesce(p_run -> 'changes', '[]'::jsonb),
    coalesce((p_run ->> 'startedAt')::timestamptz, now()), coalesce((p_run ->> 'finishedAt')::timestamptz, now()))
  on conflict (id) do nothing;
  if p_run ->> 'retryOf' is not null then
    update public.crm_dataflow_runs set status = 'retried' where id = p_run ->> 'retryOf' and status = 'retry';
  end if;
end;
$$;

-- due retries, leased for 5 minutes so two workers never retry the same run
create or replace function public.crm_dataflow_due_retries(p_limit integer default 25)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  out jsonb;
begin
  with due as (
    select id from public.crm_dataflow_runs where status = 'retry' and coalesce(next_attempt_at, now()) <= now()
    order by next_attempt_at nulls first limit least(greatest(p_limit, 1), 200) for update skip locked
  ), leased as (
    update public.crm_dataflow_runs r set next_attempt_at = now() + interval '5 minutes' from due where r.id = due.id returning r.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'workspaceId', l.workspace_id, 'flowId', l.flow_id, 'flowVersion', l.flow_version, 'eventId', l.event_id, 'idempotencyKey', l.idempotency_key,
    'sourceRecordId', l.source_record_id, 'sourceVersion', l.source_version, 'status', l.status, 'reason', l.reason, 'depth', l.depth, 'attempts', l.attempts, 'dryRun', false, 'changes', l.changes,
    'startedAt', l.started_at, 'finishedAt', l.finished_at)), '[]'::jsonb) into out from leased l;
  return out;
end;
$$;

create or replace function public.crm_dataflow_purge_claims(p_keep interval default interval '30 days')
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare
  n integer;
begin
  delete from public.crm_dataflow_claims where created_at < now() - p_keep;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- the outbox claim now also returns the correlation id, which carries a data flow's cascade depth and chain (loop prevention)
create or replace function public.crm_outbox_claim(p_worker text, p_limit integer default 50, p_lease_seconds integer default 120)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  out jsonb;
begin
  with due as (
    select o.event_id from public.genius_outbox o
    where o.status = 'pending' and o.workspace_id is not null and o.next_attempt_at <= now() and (o.locked_until is null or o.locked_until < now())
    order by o.created_at limit least(greatest(p_limit, 1), 500) for update skip locked
  ), claimed as (
    update public.genius_outbox o set locked_until = now() + make_interval(secs => p_lease_seconds), locked_by = left(p_worker, 80), attempts = o.attempts + 1
    from due where o.event_id = due.event_id returning o.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('eventId', e.event_id, 'workspaceId', e.workspace_id, 'type', e.type, 'moduleId', e.module_id, 'entityId', e.record_id,
    'version', e.record_version, 'actorId', e.actor_user_id, 'changedFields', to_jsonb(e.changed_fields), 'after', e.after_value, 'occurredAt', e.occurred_at, 'attempts', c.attempts,
    'correlationId', e.correlation_id) order by e.occurred_at), '[]'::jsonb)
  into out from claimed c join public.genius_domain_events e on e.event_id = c.event_id;
  return out;
end;
$$;

-- ---------------------------------------------------------------- grants
do $$
declare
  f text;
begin
  foreach f in array array[
    'crm_dataflow_active(text)', 'crm_dataflow_claim(text, text, text, bigint, text, bigint, text)', 'crm_dataflow_log_run(jsonb)', 'crm_dataflow_due_retries(integer)',
    'crm_dataflow_purge_claims(interval)', 'crm_outbox_claim(text, integer, integer)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  foreach f in array array[
    'crm_dataflow_list(text, boolean)', 'crm_dataflow_get(text, text)', 'crm_dataflow_save(text, jsonb, bigint)', 'crm_dataflow_set_enabled(text, text, boolean, bigint)',
    'crm_dataflow_versions_list(text, text)', 'crm_dataflow_restore(text, text, bigint, bigint)', 'crm_dataflow_delete(text, text, bigint)', 'crm_dataflow_runs_list(text, text, integer)',
    'crm_schema_snapshot_save(text, text, jsonb, jsonb)', 'crm_schema_snapshot_get(text, uuid)', 'crm_schema_snapshot_list(text, integer)', 'crm_schema_snapshot_mark_undone(text, uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  foreach f in array array['crm_dataflow_json(public.crm_dataflows)', 'crm_dataflow_clean(jsonb)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
end;
$$;
