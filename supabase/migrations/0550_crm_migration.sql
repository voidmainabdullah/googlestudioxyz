-- Zedue 0550: moving browser (localStorage) data into Postgres, safely and verifiably.
-- Additive, idempotent and non-destructive. Requires 0450 and 0500.
--
--  * a run belongs to the signed-in user who started it (auth.uid()) and is resumable: the same device + source + manifest
--    checksum returns the same run, with the batches already applied;
--  * a batch is identified by (run, kind, batch number) and carries a sha256 of its exact JSON text; the server recomputes it,
--    so a truncated or altered upload is refused, and a re-sent batch with the same checksum returns the stored result without
--    writing anything again (idempotent);
--  * ids are preserved; an existing row is NEVER overwritten (it is reported as already present, newer in the database, or a
--    conflict for a person to resolve); records whose module is missing are reported as orphans and not inserted;
--  * data from before accounts existed (un-namespaced keys) is never given to whoever signs in first: the browser can only park
--    it in crm_migration_recovery, visible to the uploader alone, until that person explicitly claims or discards it.

create table if not exists public.crm_migration_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source text not null check (source in ('namespaced', 'legacy', 'backup', 'recovery')),
  source_key text not null default '' check (length(source_key) <= 200),
  device_id text not null default '' check (length(device_id) <= 120),
  manifest_checksum text not null check (manifest_checksum ~ '^[0-9a-f]{64}$'),
  manifest jsonb not null default '{}'::jsonb check (pg_column_size(manifest) <= 262144),
  status text not null default 'running' check (status in ('running', 'verifying', 'completed', 'completed_with_issues', 'failed', 'abandoned')),
  report jsonb not null default '{}'::jsonb check (pg_column_size(report) <= 1048576),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (user_id, source, source_key, device_id, manifest_checksum)
);
alter table public.crm_migration_runs enable row level security;

create table if not exists public.crm_migration_batches (
  run_id uuid not null references public.crm_migration_runs (id) on delete cascade,
  kind text not null check (kind in ('workspace', 'module', 'record', 'object')),
  batch_no integer not null check (batch_no >= 0),
  checksum text not null check (checksum ~ '^[0-9a-f]{64}$'),
  item_count integer not null default 0,
  status text not null default 'applied' check (status in ('applied', 'failed')),
  result jsonb not null default '{}'::jsonb,
  attempts integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (run_id, kind, batch_no)
);
alter table public.crm_migration_batches enable row level security;

create table if not exists public.crm_migration_recovery (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source text not null default 'legacy_unnamespaced' check (source in ('legacy_unnamespaced', 'id_conflict', 'other_namespace')),
  checksum text not null check (checksum ~ '^[0-9a-f]{64}$'),
  payload text not null check (octet_length(payload) <= 8388608),
  summary jsonb not null default '{}'::jsonb,
  status text not null default 'quarantined' check (status in ('quarantined', 'claimed', 'discarded')),
  claimed_workspace_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, checksum)
);
alter table public.crm_migration_recovery enable row level security;

drop trigger if exists crm_migration_runs_set_updated_at on public.crm_migration_runs;
create trigger crm_migration_runs_set_updated_at before update on public.crm_migration_runs for each row execute function public.set_updated_at();
drop trigger if exists crm_migration_batches_set_updated_at on public.crm_migration_batches;
create trigger crm_migration_batches_set_updated_at before update on public.crm_migration_batches for each row execute function public.set_updated_at();
drop trigger if exists crm_migration_recovery_set_updated_at on public.crm_migration_recovery;
create trigger crm_migration_recovery_set_updated_at before update on public.crm_migration_recovery for each row execute function public.set_updated_at();

revoke all on public.crm_migration_runs, public.crm_migration_batches, public.crm_migration_recovery from anon;
revoke insert, update, delete on public.crm_migration_runs, public.crm_migration_batches, public.crm_migration_recovery from authenticated;
drop policy if exists crm_migration_runs_select_own on public.crm_migration_runs;
create policy crm_migration_runs_select_own on public.crm_migration_runs for select to authenticated using (user_id = auth.uid());
drop policy if exists crm_migration_batches_select_own on public.crm_migration_batches;
create policy crm_migration_batches_select_own on public.crm_migration_batches for select to authenticated
  using (exists (select 1 from public.crm_migration_runs r where r.id = run_id and r.user_id = auth.uid()));
drop policy if exists crm_migration_recovery_select_own on public.crm_migration_recovery;
create policy crm_migration_recovery_select_own on public.crm_migration_recovery for select to authenticated using (user_id = auth.uid());

create or replace function public.crm_sha256(p_text text)
returns text language sql immutable as $$ select encode(sha256(convert_to(p_text, 'UTF8')), 'hex') $$;

create or replace function public.crm_ts(p_value text, p_default timestamptz default now())
returns timestamptz language plpgsql immutable as $$
begin
  return coalesce(nullif(p_value, '')::timestamptz, p_default);
exception when others then
  return p_default;
end;
$$;

-- ---------------------------------------------------------------- runs
create or replace function public.crm_migration_start(p_source text, p_source_key text, p_device text, p_manifest jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_user();
  sum text := public.crm_sha256(coalesce(p_manifest, '{}'::jsonb)::text);
  r public.crm_migration_runs;
begin
  if p_source not in ('namespaced', 'backup', 'recovery') then
    -- 'legacy' data is never migrated straight into an account: it goes through crm_migration_quarantine first
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('source', 'Unsupported migration source'));
  end if;
  -- a namespaced source must be the caller's own namespace
  if p_source = 'namespaced' and p_source_key is distinct from ('u:' || uid::text) then
    perform public.crm_raise('ZD403', 'forbidden', jsonb_build_object('sourceKey', 'Only your own browser data can be migrated into your account'));
  end if;
  insert into public.crm_migration_runs (user_id, source, source_key, device_id, manifest_checksum, manifest)
  values (uid, p_source, coalesce(p_source_key, ''), coalesce(p_device, ''), sum, coalesce(p_manifest, '{}'::jsonb))
  on conflict (user_id, source, source_key, device_id, manifest_checksum) do update set updated_at = now(),
    status = case when crm_migration_runs.status in ('failed', 'abandoned') then 'running' else crm_migration_runs.status end
  returning * into r;
  return jsonb_build_object('runId', r.id, 'status', r.status, 'manifestChecksum', r.manifest_checksum, 'report', r.report,
    'batches', coalesce((select jsonb_agg(jsonb_build_object('kind', b.kind, 'batchNo', b.batch_no, 'checksum', b.checksum, 'status', b.status, 'result', b.result) order by b.kind, b.batch_no)
      from public.crm_migration_batches b where b.run_id = r.id), '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------- one batch
create or replace function public.crm_migration_apply_batch(p_run uuid, p_kind text, p_batch_no integer, p_checksum text, p_items_text text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_user();
  run public.crm_migration_runs;
  b public.crm_migration_batches;
  items jsonb;
  it jsonb;
  ws text;
  iid text;
  applied integer := 0;
  present integer := 0;
  newer integer := 0;
  conflicts jsonb := '[]'::jsonb;
  orphans jsonb := '[]'::jsonb;
  errors jsonb := '[]'::jsonb;
  warnings jsonb := '[]'::jsonb;
  res jsonb;
  ex_updated timestamptz;
  ex_checksum text;
  personal text;
  item_updated timestamptz;
  dangling jsonb;
  mid text;
  fld jsonb;
  pos integer;
begin
  select * into run from public.crm_migration_runs where id = p_run and user_id = uid;
  if not found then
    perform public.crm_raise('ZD404', 'migration_not_found', jsonb_build_object('runId', p_run));
  end if;
  if p_kind not in ('workspace', 'module', 'record', 'object') then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('kind', 'Unknown batch kind'));
  end if;
  if octet_length(p_items_text) > 4194304 then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('items', 'A batch may be at most 4 MB'));
  end if;
  if public.crm_sha256(p_items_text) <> p_checksum then
    perform public.crm_raise('ZD422', 'checksum_mismatch', jsonb_build_object('expected', p_checksum, 'received', public.crm_sha256(p_items_text)), 'The batch arrived damaged. It was not applied; send it again.');
  end if;
  select * into b from public.crm_migration_batches where run_id = p_run and kind = p_kind and batch_no = p_batch_no;
  if found then
    if b.checksum <> p_checksum then
      perform public.crm_raise('ZD409', 'batch_mismatch', jsonb_build_object('kind', p_kind, 'batchNo', p_batch_no), 'This batch number was already used for different data in this run.');
    end if;
    if b.status = 'applied' then
      update public.crm_migration_batches set attempts = attempts + 1 where run_id = p_run and kind = p_kind and batch_no = p_batch_no;
      return b.result || jsonb_build_object('replayed', true);
    end if;
  end if;
  begin
    items := p_items_text::jsonb;
  exception when others then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('items', 'The batch is not valid JSON'));
  end;
  if jsonb_typeof(items) <> 'array' or jsonb_array_length(items) > 2000 then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('items', 'A batch is a list of at most 2000 items'));
  end if;
  select id into personal from public.workspaces where owner_id = uid and is_personal and deleted_at is null;

  for it in select * from jsonb_array_elements(items) loop
    iid := it ->> 'id';
    ws := case when p_kind = 'workspace' then iid else it ->> 'workspaceId' end;
    item_updated := public.crm_ts(it ->> 'updatedAt', null);
    begin
      if iid is null or iid !~ '^[A-Za-z0-9_.:-]{1,160}$' or ws is null or ws !~ '^[A-Za-z0-9_-]{1,80}$' then
        errors := errors || jsonb_build_object('id', iid, 'error', 'invalid id');
        continue;
      end if;

      if p_kind = 'workspace' then
        if exists (select 1 from public.workspaces where id = iid) then
          if public.crm_member_role(iid, uid) = 'owner' then
            present := present + 1;
          else
            -- the id belongs to someone else's workspace: nothing is merged into it
            conflicts := conflicts || jsonb_build_object('id', iid, 'reason', 'workspace_id_taken');
          end if;
          continue;
        end if;
        insert into public.workspaces (id, name, description, icon, color, kind, is_personal, owner_id, settings, created_at)
        values (iid, left(coalesce(nullif(it ->> 'name', ''), 'Workspace'), 120), left(it ->> 'description', 2000), left(coalesce(it ->> 'icon', 'Folder'), 60), left(coalesce(it ->> 'color', '#8ab4f8'), 40),
          case when it ->> 'kind' = 'home' and personal is null then 'home' else 'project' end, it ->> 'kind' = 'home' and personal is null, uid,
          coalesce(it -> 'settings', '{}'::jsonb), public.crm_ts(it ->> 'createdAt'));
        insert into public.workspace_members (workspace_id, user_id, role) values (iid, uid, 'owner');
        if it ->> 'kind' = 'home' and personal is null then personal := iid; end if;
        applied := applied + 1;
        continue;
      end if;

      if not public.crm_has_permission(ws, 'data.import', uid) then
        errors := errors || jsonb_build_object('id', iid, 'workspaceId', ws, 'error', 'forbidden');
        continue;
      end if;

      if p_kind = 'module' then
        select updated_at into ex_updated from public.crm_modules where workspace_id = ws and id = iid;
        if found then
          if item_updated is null or ex_updated >= item_updated then newer := newer + 1; else conflicts := conflicts || jsonb_build_object('id', iid, 'workspaceId', ws, 'reason', 'module_exists_older_in_database'); end if;
          continue;
        end if;
        insert into public.crm_modules (workspace_id, id, name, kind, position, def, created_by, updated_by, created_at, updated_at)
        values (ws, iid, left(coalesce(nullif(it ->> 'name', ''), 'Module'), 200), case when it ->> 'kind' in ('entity', 'transaction', 'log', 'ledger', 'junction') then it ->> 'kind' else 'entity' end,
          coalesce((it ->> 'order')::integer, 0), it - array['id', 'workspaceId', 'name', 'kind', 'order', 'fields', 'version', 'createdAt', 'updatedAt', 'deletedAt'] || jsonb_build_object('migratedFrom', run.source),
          uid, uid, public.crm_ts(it ->> 'createdAt'), coalesce(item_updated, now()));
        pos := 0;
        for fld in select * from jsonb_array_elements(coalesce(it -> 'fields', '[]'::jsonb)) loop
          if fld ->> 'id' is null or fld ->> 'id' !~ '^[A-Za-z0-9_.:-]{1,120}$' then
            warnings := warnings || jsonb_build_object('id', iid, 'warning', 'skipped a field without a valid id');
            continue;
          end if;
          insert into public.crm_fields (workspace_id, module_id, id, name, label, type, required, is_unique, position, config)
          values (ws, iid, fld ->> 'id', coalesce(fld ->> 'name', ''), coalesce(nullif(fld ->> 'label', ''), fld ->> 'id'),
            case when fld ->> 'type' in ('shortText', 'longText', 'number', 'currency', 'email', 'phone', 'website', 'date', 'datetime', 'dropdown', 'multiSelect', 'radio', 'checkboxes', 'yesNo', 'address', 'file', 'image', 'document', 'signature', 'user', 'relationship', 'formula', 'autoId', 'rating', 'percentage', 'tags', 'time', 'color', 'password') then fld ->> 'type' else 'shortText' end,
            coalesce((fld ->> 'required')::boolean, false), coalesce((fld ->> 'unique')::boolean, false), coalesce((fld ->> 'order')::integer, pos),
            fld - array['id', 'name', 'label', 'type', 'required', 'unique', 'order'])
          on conflict do nothing;
          if fld ->> 'type' in ('dropdown', 'radio') and jsonb_typeof(fld -> 'pipeline') = 'object' then
            insert into public.crm_pipelines (workspace_id, module_id, field_id, name, track_time_in_stage)
            values (ws, iid, fld ->> 'id', coalesce(fld ->> 'label', ''), coalesce((fld #>> '{pipeline,trackTimeInStage}')::boolean, false)) on conflict do nothing;
            insert into public.crm_pipeline_stages (workspace_id, module_id, field_id, stage_id, label, color, position)
            select ws, iid, fld ->> 'id', o ->> 'id', coalesce(o ->> 'label', ''), o ->> 'color', (n - 1)::integer
            from jsonb_array_elements(coalesce(fld -> 'options', '[]'::jsonb)) with ordinality as t(o, n) where o ->> 'id' is not null on conflict do nothing;
          end if;
          pos := pos + 1;
        end loop;
        applied := applied + 1;

      elsif p_kind = 'record' then
        mid := it ->> 'moduleId';
        if mid is null or not exists (select 1 from public.crm_modules where workspace_id = ws and id = mid and deleted_at is null) then
          orphans := orphans || jsonb_build_object('id', iid, 'workspaceId', ws, 'moduleId', mid);
          continue;
        end if;
        if jsonb_typeof(coalesce(it -> 'data', '{}'::jsonb)) <> 'object' or pg_column_size(it -> 'data') > 262144 then
          errors := errors || jsonb_build_object('id', iid, 'error', 'record data is not an object or is too large');
          continue;
        end if;
        select updated_at into ex_updated from public.crm_records where workspace_id = ws and id = iid;
        if found then
          if item_updated is null or ex_updated >= item_updated then newer := newer + 1; else conflicts := conflicts || jsonb_build_object('id', iid, 'workspaceId', ws, 'reason', 'record_exists_older_in_database'); end if;
          continue;
        end if;
        insert into public.crm_records (workspace_id, id, module_id, data, meta, archived, version, created_by, updated_by, created_at, updated_at, deleted_at)
        values (ws, iid, mid, coalesce(it -> 'data', '{}'::jsonb),
          coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(coalesce(it -> 'meta', '{}'::jsonb)) e where e.key in ('source', 'origin', 'attachments', 'stageEnteredAt', 'legacyCreatedBy')), '{}'::jsonb)
            || jsonb_build_object('migrated', jsonb_build_object('runId', p_run, 'at', now())),
          coalesce((it ->> 'archived')::boolean, false), 1, uid, uid, public.crm_ts(it ->> 'createdAt'), coalesce(item_updated, now()), public.crm_ts(it ->> 'deletedAt', null));
        insert into public.crm_record_versions (workspace_id, record_id, version, module_id, op, data, meta, actor_id)
        select workspace_id, id, 1, module_id, 'migrate', data, meta, uid from public.crm_records where workspace_id = ws and id = iid;
        applied := applied + 1;

      else
        if (it ->> 'kind') is null or public.crm_object_permission(it ->> 'kind', true) is null then
          errors := errors || jsonb_build_object('id', iid, 'error', 'unknown object kind');
          continue;
        end if;
        select updated_at into ex_updated from public.crm_objects where workspace_id = ws and kind = it ->> 'kind' and id = iid;
        if found then
          if item_updated is null or ex_updated >= item_updated then newer := newer + 1; else conflicts := conflicts || jsonb_build_object('id', iid, 'kind', it ->> 'kind', 'workspaceId', ws, 'reason', 'object_exists_older_in_database'); end if;
          continue;
        end if;
        if it ->> 'moduleId' is not null and not exists (select 1 from public.crm_modules where workspace_id = ws and id = it ->> 'moduleId') then
          orphans := orphans || jsonb_build_object('id', iid, 'kind', it ->> 'kind', 'workspaceId', ws, 'moduleId', it ->> 'moduleId');
          continue;
        end if;
        insert into public.crm_objects (workspace_id, kind, id, module_id, parent_id, name, position, doc, created_by, updated_by, created_at, updated_at)
        values (ws, it ->> 'kind', iid, it ->> 'moduleId', it ->> 'parentId', left(coalesce(it ->> 'name', ''), 300), coalesce((it ->> 'position')::integer, 0),
          coalesce(it -> 'doc', '{}'::jsonb), uid, uid, public.crm_ts(it ->> 'createdAt'), coalesce(item_updated, now()));
        applied := applied + 1;
      end if;
    exception when others then
      errors := errors || jsonb_build_object('id', iid, 'error', left(sqlerrm, 200));
    end;
  end loop;

  -- relationship rows for migrated records, once the whole batch is in (dangling links are reported, never invented)
  if p_kind = 'record' then
    for it in select * from jsonb_array_elements(items) loop
      if exists (select 1 from public.crm_records r where r.workspace_id = it ->> 'workspaceId' and r.id = it ->> 'id' and r.meta #>> '{migrated,runId}' = p_run::text) then
        dangling := public.crm_sync_relationships(it ->> 'workspaceId', it ->> 'moduleId', it ->> 'id', coalesce(it -> 'data', '{}'::jsonb), null, 'migrate');
        if jsonb_array_length(dangling) > 0 then warnings := warnings || jsonb_build_object('id', it ->> 'id', 'danglingLinks', dangling); end if;
      end if;
    end loop;
  end if;

  res := jsonb_build_object('kind', p_kind, 'batchNo', p_batch_no, 'items', jsonb_array_length(items), 'applied', applied, 'alreadyPresent', present, 'newerInDatabase', newer,
    'conflicts', conflicts, 'orphans', orphans, 'errors', errors, 'warnings', (select coalesce(jsonb_agg(w), '[]'::jsonb) from (select w from jsonb_array_elements(warnings) w limit 200) x));
  insert into public.crm_migration_batches (run_id, kind, batch_no, checksum, item_count, status, result)
  values (p_run, p_kind, p_batch_no, p_checksum, jsonb_array_length(items), 'applied', res)
  on conflict (run_id, kind, batch_no) do update set status = 'applied', result = excluded.result, attempts = crm_migration_batches.attempts + 1;
  perform public.crm_audit(uid, coalesce(personal, (items -> 0 ->> 'workspaceId')), 'data.migrated', 'migration', p_run::text, null, 'notice',
    left(format('Migrated %s %s item(s) from browser storage (%s already present, %s newer in database, %s conflicts, %s orphans)', applied, p_kind, present, newer, jsonb_array_length(conflicts), jsonb_array_length(orphans)), 2000),
    jsonb_build_object('runId', p_run, 'kind', p_kind, 'batchNo', p_batch_no));
  return res;
end;
$$;

-- Which of these items exist in the database now (any state)? p_items: [{ kind, workspaceId, id, objectKind? }]
create or replace function public.crm_migration_verify(p_run uuid, p_items jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_user();
  missing jsonb;
  total integer;
begin
  if not exists (select 1 from public.crm_migration_runs where id = p_run and user_id = uid) then
    perform public.crm_raise('ZD404', 'migration_not_found', jsonb_build_object('runId', p_run));
  end if;
  select count(*), coalesce(jsonb_agg(i) filter (where not found_it), '[]'::jsonb) into total, missing from (
    select i, case i ->> 'kind'
      when 'workspace' then exists (select 1 from public.workspaces w where w.id = i ->> 'id' and public.crm_is_member(w.id, uid))
      when 'module' then public.crm_is_member(i ->> 'workspaceId', uid) and exists (select 1 from public.crm_modules m where m.workspace_id = i ->> 'workspaceId' and m.id = i ->> 'id')
      when 'record' then public.crm_is_member(i ->> 'workspaceId', uid) and exists (select 1 from public.crm_records r where r.workspace_id = i ->> 'workspaceId' and r.id = i ->> 'id')
      when 'object' then public.crm_is_member(i ->> 'workspaceId', uid) and exists (select 1 from public.crm_objects o where o.workspace_id = i ->> 'workspaceId' and o.kind = i ->> 'objectKind' and o.id = i ->> 'id')
      else false end as found_it
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) i) q;
  return jsonb_build_object('checked', total, 'present', total - jsonb_array_length(missing), 'missing', missing);
end;
$$;

create or replace function public.crm_migration_finish(p_run uuid, p_status text, p_report jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_user();
  r public.crm_migration_runs;
  rec public.crm_records;
  dangling integer := 0;
begin
  if p_status not in ('verifying', 'completed', 'completed_with_issues', 'failed', 'abandoned') then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('status', 'Unknown status'));
  end if;
  if not exists (select 1 from public.crm_migration_runs where id = p_run and user_id = uid) then
    perform public.crm_raise('ZD404', 'migration_not_found', jsonb_build_object('runId', p_run));
  end if;
  -- links between records that arrived in different batches can only be connected once everything is in
  if p_status = 'verifying' then
    for rec in select * from public.crm_records where meta #>> '{migrated,runId}' = p_run::text and public.crm_is_member(workspace_id, uid) loop
      if jsonb_array_length(public.crm_sync_relationships(rec.workspace_id, rec.module_id, rec.id, rec.data, null, 'migrate')) > 0 then
        dangling := dangling + 1;
      end if;
    end loop;
  end if;
  update public.crm_migration_runs set status = p_status, report = coalesce(p_report, '{}'::jsonb), completed_at = case when p_status like 'completed%' then now() end
  where id = p_run and user_id = uid returning * into r;
  if not found then
    perform public.crm_raise('ZD404', 'migration_not_found', jsonb_build_object('runId', p_run));
  end if;
  return jsonb_build_object('runId', r.id, 'status', r.status, 'completedAt', r.completed_at, 'recordsWithDanglingLinks', dangling);
end;
$$;

create or replace function public.crm_migration_runs_list()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_user();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('runId', id, 'source', source, 'deviceId', device_id, 'status', status, 'report', report, 'createdAt', created_at, 'completedAt', completed_at) order by created_at desc)
    from public.crm_migration_runs where user_id = uid), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------- recovery (quarantine) for ambiguous data
create or replace function public.crm_migration_quarantine(p_source text, p_checksum text, p_payload text, p_summary jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_user();
  r public.crm_migration_recovery;
begin
  if public.crm_sha256(p_payload) <> p_checksum then
    perform public.crm_raise('ZD422', 'checksum_mismatch', jsonb_build_object('expected', p_checksum), 'The data arrived damaged. Nothing was stored.');
  end if;
  insert into public.crm_migration_recovery (user_id, source, checksum, payload, summary)
  values (uid, p_source, p_checksum, p_payload, coalesce(p_summary, '{}'::jsonb))
  on conflict (user_id, checksum) do update set updated_at = now()
  returning * into r;
  return jsonb_build_object('id', r.id, 'status', r.status, 'source', r.source, 'summary', r.summary, 'createdAt', r.created_at);
end;
$$;

create or replace function public.crm_migration_recovery_list()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_user();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'source', source, 'status', status, 'summary', summary, 'claimedWorkspaceId', claimed_workspace_id, 'createdAt', created_at) order by created_at desc)
    from public.crm_migration_recovery where user_id = uid), '[]'::jsonb);
end;
$$;

create or replace function public.crm_migration_recovery_get(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  r public.crm_migration_recovery;
begin
  select * into r from public.crm_migration_recovery where id = p_id and user_id = public.crm_require_user();
  if not found then
    perform public.crm_raise('ZD404', 'not_found', jsonb_build_object('id', p_id));
  end if;
  return jsonb_build_object('id', r.id, 'source', r.source, 'status', r.status, 'checksum', r.checksum, 'payload', r.payload, 'summary', r.summary);
end;
$$;

create or replace function public.crm_migration_recovery_resolve(p_id uuid, p_status text, p_workspace text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_user();
  r public.crm_migration_recovery;
begin
  if p_status not in ('claimed', 'discarded') then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('status', 'Use claimed or discarded'));
  end if;
  if p_status = 'claimed' and (p_workspace is null or public.crm_member_role(p_workspace, uid) is distinct from 'owner') then
    perform public.crm_raise('ZD403', 'forbidden', jsonb_build_object('workspaceId', 'Recovered data can only be claimed into a workspace you own'));
  end if;
  update public.crm_migration_recovery set status = p_status, claimed_workspace_id = case when p_status = 'claimed' then p_workspace end,
    payload = case when p_status = 'discarded' then '' else payload end
  where id = p_id and user_id = uid and status = 'quarantined' returning * into r;
  if not found then
    perform public.crm_raise('ZD404', 'not_found', jsonb_build_object('id', p_id));
  end if;
  perform public.crm_audit(uid, p_workspace, 'data.recovery_' || p_status, 'migration', p_id::text, null, 'notice', 'Recovered browser data ' || p_status);
  return jsonb_build_object('id', r.id, 'status', r.status, 'claimedWorkspaceId', r.claimed_workspace_id);
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array['crm_sha256(text)', 'crm_ts(text, timestamptz)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  foreach f in array array[
    'crm_migration_start(text, text, text, jsonb)', 'crm_migration_apply_batch(uuid, text, integer, text, text)', 'crm_migration_verify(uuid, jsonb)',
    'crm_migration_finish(uuid, text, jsonb)', 'crm_migration_runs_list()', 'crm_migration_quarantine(text, text, text, jsonb)', 'crm_migration_recovery_list()',
    'crm_migration_recovery_get(uuid)', 'crm_migration_recovery_resolve(uuid, text, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end;
$$;
