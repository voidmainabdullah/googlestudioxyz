-- Zedue 0500: Postgres is the single source of truth for CRM data.
-- Generic JSONB records (no table per module) described by schema metadata (modules + fields), relationship rows with
-- referential integrity, pipelines/stages derived from stage fields, generic workspace objects (views, forms, dashboards,
-- widgets, workflows, data flows, templates, engine/studio documents, settings, activities, workflow runs), an append-only
-- record history, a payload-free realtime change feed, and transactional domain events + outbox (extending 0350's tables).
-- Additive, idempotent and non-destructive. Requires 0001, 0101 (crm_audit_events), 0350 (genius_domain_events/outbox), 0450.
--
-- Guarantees enforced by the database:
--  * every row carries workspace_id and every primary key starts with it: ids chosen by a browser can never collide with or
--    reach another tenant's rows; foreign keys are composite, so a relationship can only point inside its own workspace;
--  * authenticated users cannot read or write the CRM tables directly (no table privileges): every read and write goes through
--    the SECURITY DEFINER functions below, which take the actor from auth.uid(), check membership + permission, mask fields the
--    member may not see, validate data against the module schema and fail closed;
--  * writes carry the version the caller last saw; a stale version raises ZD409 version_conflict and changes nothing;
--  * the record row, its history row, relationship rows, audit row, domain events, outbox rows and change-feed row are written
--    in ONE transaction (one function call): either all of them exist or none do.

-- ---------------------------------------------------------------- helpers
create or replace function public.crm_is_empty(v jsonb)
returns boolean language sql immutable as $$
  select v is null or jsonb_typeof(v) = 'null'
    or (jsonb_typeof(v) = 'string' and v #>> '{}' = '')
    or (jsonb_typeof(v) = 'array' and jsonb_array_length(v) = 0)
    or (jsonb_typeof(v) = 'object' and not exists (select 1 from jsonb_each(v) e where not (jsonb_typeof(e.value) = 'null' or (jsonb_typeof(e.value) = 'string' and e.value #>> '{}' = ''))));
$$;

create or replace function public.crm_raise(p_code text, p_message text, p_detail jsonb default null, p_hint text default null)
returns void language plpgsql as $$
begin
  raise exception using errcode = p_code, message = p_message, detail = coalesce(p_detail, '{}'::jsonb)::text, hint = coalesce(p_hint, '');
end;
$$;

-- ---------------------------------------------------------------- schema metadata
create table if not exists public.crm_modules (
  workspace_id text not null references public.workspaces (id) on delete cascade,
  id text not null check (id ~ '^[A-Za-z0-9_.:-]{1,120}$'),
  name text not null check (length(name) between 1 and 200),
  kind text not null default 'entity' check (kind in ('entity', 'transaction', 'log', 'ledger', 'junction')),
  position integer not null default 0,
  -- everything else the app keeps on a module (icon, colour, parent, permissions, constraints, counters, ...)
  def jsonb not null default '{}'::jsonb check (jsonb_typeof(def) = 'object' and pg_column_size(def) <= 262144),
  version bigint not null default 1 check (version >= 1),
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (workspace_id, id)
);
create index if not exists crm_modules_live_idx on public.crm_modules (workspace_id, position) where deleted_at is null;
alter table public.crm_modules enable row level security;

create table if not exists public.crm_fields (
  workspace_id text not null,
  module_id text not null,
  id text not null check (id ~ '^[A-Za-z0-9_.:-]{1,120}$'),
  name text not null default '' check (length(name) <= 200),
  label text not null check (length(label) between 1 and 200),
  type text not null check (type in ('shortText', 'longText', 'number', 'currency', 'email', 'phone', 'website', 'date', 'datetime', 'dropdown', 'multiSelect', 'radio', 'checkboxes', 'yesNo', 'address', 'file', 'image', 'document', 'signature', 'user', 'relationship', 'formula', 'autoId', 'rating', 'percentage', 'tags', 'time', 'color', 'password')),
  required boolean not null default false,
  is_unique boolean not null default false,
  position integer not null default 0,
  -- the full field definition (options, validation limits, relation, pipeline, per-role access, ...)
  config jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object' and pg_column_size(config) <= 131072),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (workspace_id, module_id, id),
  foreign key (workspace_id, module_id) references public.crm_modules (workspace_id, id) on delete cascade
);
create index if not exists crm_fields_live_idx on public.crm_fields (workspace_id, module_id, position) where deleted_at is null;
alter table public.crm_fields enable row level security;

-- pipelines are derived from stage fields (a dropdown/radio field with a `pipeline` config) whenever a module is saved
create table if not exists public.crm_pipelines (
  workspace_id text not null,
  module_id text not null,
  field_id text not null,
  name text not null default '',
  track_time_in_stage boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, module_id, field_id),
  foreign key (workspace_id, module_id, field_id) references public.crm_fields (workspace_id, module_id, id) on delete cascade
);
alter table public.crm_pipelines enable row level security;

create table if not exists public.crm_pipeline_stages (
  workspace_id text not null,
  module_id text not null,
  field_id text not null,
  stage_id text not null,
  label text not null default '',
  color text,
  position integer not null default 0,
  required_fields text[] not null default '{}',
  -- stages a record may move to next; null = any stage
  allowed_next text[],
  primary key (workspace_id, module_id, field_id, stage_id),
  foreign key (workspace_id, module_id, field_id) references public.crm_pipelines (workspace_id, module_id, field_id) on delete cascade
);
alter table public.crm_pipeline_stages enable row level security;

-- ---------------------------------------------------------------- records (generic JSONB)
create table if not exists public.crm_records (
  workspace_id text not null,
  id text not null check (id ~ '^[A-Za-z0-9_.:-]{1,120}$'),
  module_id text not null,
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object' and pg_column_size(data) <= 262144),
  -- source, origin, attachments, stageEnteredAt, migration provenance
  meta jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object' and pg_column_size(meta) <= 131072),
  archived boolean not null default false,
  version bigint not null default 1 check (version >= 1),
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  search tsvector generated always as (jsonb_to_tsvector('simple'::regconfig, data, '["string", "numeric"]'::jsonb)) stored,
  primary key (workspace_id, id),
  foreign key (workspace_id, module_id) references public.crm_modules (workspace_id, id) on delete cascade
);
create index if not exists crm_records_module_idx on public.crm_records (workspace_id, module_id, updated_at desc) where deleted_at is null;
create index if not exists crm_records_trash_idx on public.crm_records (workspace_id, deleted_at) where deleted_at is not null;
create index if not exists crm_records_data_idx on public.crm_records using gin (data jsonb_path_ops);
create index if not exists crm_records_search_idx on public.crm_records using gin (search);
alter table public.crm_records enable row level security;

create table if not exists public.crm_relationships (
  workspace_id text not null,
  field_id text not null,
  from_module_id text not null,
  from_record_id text not null,
  to_module_id text not null,
  to_record_id text not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, field_id, from_record_id, to_record_id),
  foreign key (workspace_id, from_record_id) references public.crm_records (workspace_id, id) on delete cascade,
  foreign key (workspace_id, to_record_id) references public.crm_records (workspace_id, id) on delete cascade
);
create index if not exists crm_relationships_to_idx on public.crm_relationships (workspace_id, to_record_id);
alter table public.crm_relationships enable row level security;

create table if not exists public.crm_record_versions (
  workspace_id text not null,
  record_id text not null,
  version bigint not null,
  module_id text not null,
  op text not null check (op in ('create', 'update', 'delete', 'restore', 'archive', 'unarchive', 'purge', 'migrate')),
  data jsonb not null,
  meta jsonb not null default '{}'::jsonb,
  actor_id uuid,
  created_at timestamptz not null default now(),
  primary key (workspace_id, record_id, version)
);
alter table public.crm_record_versions enable row level security;
drop trigger if exists crm_record_versions_append_only on public.crm_record_versions;
create trigger crm_record_versions_append_only before update or delete on public.crm_record_versions for each row execute function public.genius_append_only();

-- ---------------------------------------------------------------- workspace objects (views, dashboards, widgets, workflows, ...)
create table if not exists public.crm_objects (
  workspace_id text not null references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('view', 'form', 'dashboard', 'widget', 'workflow', 'dataflow', 'template', 'engine', 'studio', 'settings', 'profile', 'role', 'activity', 'workflow_run')),
  id text not null check (id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  module_id text,
  -- a widget's dashboard
  parent_id text,
  name text not null default '' check (length(name) <= 300),
  position integer not null default 0,
  doc jsonb not null default '{}'::jsonb check (jsonb_typeof(doc) = 'object' and pg_column_size(doc) <= 1048576),
  version bigint not null default 1 check (version >= 1),
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (workspace_id, kind, id)
);
create index if not exists crm_objects_live_idx on public.crm_objects (workspace_id, kind, position) where deleted_at is null;
create index if not exists crm_objects_parent_idx on public.crm_objects (workspace_id, parent_id) where parent_id is not null;
alter table public.crm_objects enable row level security;

-- ---------------------------------------------------------------- realtime change feed (ids and versions only, never data)
create table if not exists public.crm_change_feed (
  id bigint generated always as identity primary key,
  workspace_id text not null references public.workspaces (id) on delete cascade,
  entity text not null check (entity in ('record', 'module', 'object', 'workspace')),
  entity_kind text,
  entity_id text not null,
  module_id text,
  version bigint,
  op text not null,
  actor_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists crm_change_feed_ws_idx on public.crm_change_feed (workspace_id, id);
alter table public.crm_change_feed enable row level security;

-- ---------------------------------------------------------------- domain events + outbox: 0350's tables, now workspace-aware
alter table public.genius_domain_events add column if not exists workspace_id text;
alter table public.genius_domain_events add column if not exists record_version bigint;
alter table public.genius_domain_events drop constraint if exists genius_domain_events_type_check;
alter table public.genius_domain_events add constraint genius_domain_events_type_check check (type in (
  'record.created', 'record.updated', 'record.deleted', 'record.restored', 'record.archived', 'record.purged',
  'field.changed', 'stage.transitioned', 'schema.changed', 'object.changed'));
create index if not exists genius_domain_events_ws_idx on public.genius_domain_events (workspace_id, occurred_at desc) where workspace_id is not null;
alter table public.genius_outbox add column if not exists workspace_id text;
alter table public.genius_outbox add column if not exists locked_until timestamptz;
alter table public.genius_outbox add column if not exists locked_by text;

drop policy if exists genius_domain_events_select_workspace on public.genius_domain_events;
create policy genius_domain_events_select_workspace on public.genius_domain_events for select to authenticated
  using (workspace_id is not null and public.crm_has_permission(workspace_id, 'audit.read'));

-- ---------------------------------------------------------------- privileges: no direct table access for API roles
revoke all on public.crm_modules, public.crm_fields, public.crm_pipelines, public.crm_pipeline_stages, public.crm_records,
  public.crm_relationships, public.crm_record_versions, public.crm_objects from anon, authenticated;
revoke all on public.crm_change_feed from anon;
revoke insert, update, delete on public.crm_change_feed from authenticated;
grant select on public.crm_change_feed to authenticated;

-- RLS policies stay in place as a second layer (they apply if a grant is ever added back, and to Realtime)
drop policy if exists crm_modules_select on public.crm_modules;
create policy crm_modules_select on public.crm_modules for select to authenticated using (public.crm_has_permission(workspace_id, 'schema.read'));
drop policy if exists crm_fields_select on public.crm_fields;
create policy crm_fields_select on public.crm_fields for select to authenticated using (public.crm_has_permission(workspace_id, 'schema.read'));
drop policy if exists crm_pipelines_select on public.crm_pipelines;
create policy crm_pipelines_select on public.crm_pipelines for select to authenticated using (public.crm_has_permission(workspace_id, 'schema.read'));
drop policy if exists crm_pipeline_stages_select on public.crm_pipeline_stages;
create policy crm_pipeline_stages_select on public.crm_pipeline_stages for select to authenticated using (public.crm_has_permission(workspace_id, 'schema.read'));
drop policy if exists crm_records_select on public.crm_records;
create policy crm_records_select on public.crm_records for select to authenticated using (public.crm_has_permission(workspace_id, 'records.read'));
drop policy if exists crm_relationships_select on public.crm_relationships;
create policy crm_relationships_select on public.crm_relationships for select to authenticated using (public.crm_has_permission(workspace_id, 'records.read'));
drop policy if exists crm_record_versions_select on public.crm_record_versions;
create policy crm_record_versions_select on public.crm_record_versions for select to authenticated using (public.crm_has_permission(workspace_id, 'audit.read'));
drop policy if exists crm_objects_select on public.crm_objects;
create policy crm_objects_select on public.crm_objects for select to authenticated using (public.crm_has_permission(workspace_id, 'schema.read'));
drop policy if exists crm_change_feed_select on public.crm_change_feed;
create policy crm_change_feed_select on public.crm_change_feed for select to authenticated using (public.crm_is_member(workspace_id));

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'crm_change_feed') then
    alter publication supabase_realtime add table public.crm_change_feed;
  end if;
end;
$$;

-- ---------------------------------------------------------------- events, feed and audit (internal)
create or replace function public.crm_emit(p_workspace text, p_type text, p_module text, p_entity text, p_version bigint, p_actor uuid, p_before jsonb, p_after jsonb, p_changed text[], p_correlation text default null)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  eid text := 'evt_' || replace(gen_random_uuid()::text, '-', '');
  owner uuid;
begin
  select owner_id into owner from public.workspaces where id = p_workspace;
  insert into public.genius_domain_events (event_id, tenant_id, workspace_id, type, module_id, record_id, record_version, actor_user_id, before_value, after_value, changed_fields, correlation_id)
  values (eid, owner, p_workspace, p_type, coalesce(p_module, ''), p_entity, p_version, p_actor, p_before, p_after, coalesce(p_changed, '{}'), p_correlation);
  insert into public.genius_outbox (event_id, tenant_id, workspace_id) values (eid, owner, p_workspace);
  return eid;
end;
$$;

create or replace function public.crm_feed(p_workspace text, p_entity text, p_kind text, p_id text, p_module text, p_version bigint, p_op text, p_actor uuid)
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.crm_change_feed (workspace_id, entity, entity_kind, entity_id, module_id, version, op, actor_id)
  values (p_workspace, p_entity, p_kind, p_id, p_module, p_version, p_op, p_actor);
$$;

create or replace function public.crm_audit(p_actor uuid, p_workspace text, p_action text, p_entity text, p_entity_id text, p_module text, p_severity text, p_summary text, p_details jsonb default '{}'::jsonb, p_notify boolean default false)
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.crm_audit_events (actor_id, workspace_id, action, entity, entity_id, module_id, severity, summary, details, notify_admins)
  values (p_actor, p_workspace, left(p_action, 80), left(p_entity, 40), p_entity_id, p_module, p_severity, left(coalesce(p_summary, ''), 2000), coalesce(p_details, '{}'::jsonb), p_notify);
$$;

-- ---------------------------------------------------------------- JSON shapes returned to the app
create or replace function public.crm_field_json(f public.crm_fields)
returns jsonb language sql immutable as $$
  select f.config || jsonb_build_object('id', f.id, 'name', f.name, 'label', f.label, 'type', f.type, 'required', f.required, 'unique', f.is_unique, 'order', f.position);
$$;

create or replace function public.crm_module_json(m public.crm_modules)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select m.def || jsonb_build_object(
    'id', m.id, 'workspaceId', m.workspace_id, 'name', m.name, 'kind', m.kind, 'order', m.position,
    'fields', coalesce((select jsonb_agg(public.crm_field_json(f) order by f.position, f.id) from public.crm_fields f where f.workspace_id = m.workspace_id and f.module_id = m.id and f.deleted_at is null), '[]'::jsonb),
    'version', m.version, 'createdAt', m.created_at, 'updatedAt', m.updated_at, 'deletedAt', m.deleted_at);
$$;

-- p_access: { fieldId: 'view' | 'hidden' } for the reader; hidden fields are removed from data
create or replace function public.crm_record_json(r public.crm_records, p_access jsonb default '{}'::jsonb)
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'id', r.id, 'workspaceId', r.workspace_id, 'moduleId', r.module_id,
    'data', (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) from jsonb_each(r.data) e where coalesce(p_access ->> e.key, '') <> 'hidden'),
    'meta', r.meta, 'archived', r.archived, 'version', r.version, 'createdBy', r.created_by, 'updatedBy', r.updated_by,
    'createdAt', r.created_at, 'updatedAt', r.updated_at, 'deletedAt', r.deleted_at);
$$;

create or replace function public.crm_object_json(o public.crm_objects)
returns jsonb language sql immutable as $$
  select jsonb_build_object('kind', o.kind, 'id', o.id, 'workspaceId', o.workspace_id, 'moduleId', o.module_id, 'parentId', o.parent_id,
    'name', o.name, 'position', o.position, 'doc', o.doc, 'version', o.version, 'createdBy', o.created_by, 'updatedBy', o.updated_by,
    'createdAt', o.created_at, 'updatedAt', o.updated_at, 'deletedAt', o.deleted_at);
$$;

-- ---------------------------------------------------------------- record validation against the module schema
-- Returns { fieldId: message } (empty object = valid). Values that did not change on an update are not judged again, so
-- records saved under older rules stay editable. p_mode: create | update | migrate (migrate only checks the shape).
create or replace function public.crm_validate_record(p_workspace text, p_module text, p_record text, p_new jsonb, p_old jsonb, p_mode text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  errs jsonb := '{}'::jsonb;
  f public.crm_fields;
  v jsonb;
  k text;
  s text;
  n numeric;
  lim numeric;
  opts jsonb;
  single boolean;
  pipe jsonb;
  from_stage text;
  allowed jsonb;
  req text;
  grp jsonb;
  m public.crm_modules;
begin
  if p_new is null or jsonb_typeof(p_new) <> 'object' then
    return jsonb_build_object('_', 'Record data must be an object');
  end if;
  if pg_column_size(p_new) > 262144 then
    return jsonb_build_object('_', 'This record is too large (256 KB at most)');
  end if;
  if p_mode = 'migrate' then
    return errs;
  end if;
  for k in select jsonb_object_keys(p_new) loop
    if not exists (select 1 from public.crm_fields cf where cf.workspace_id = p_workspace and cf.module_id = p_module and cf.id = k and cf.deleted_at is null)
       and (p_old is null or (p_old -> k) is distinct from (p_new -> k)) then
      errs := errs || jsonb_build_object(k, 'Unknown field');
    end if;
  end loop;
  for f in select * from public.crm_fields cf where cf.workspace_id = p_workspace and cf.module_id = p_module and cf.deleted_at is null order by cf.position loop
    v := p_new -> f.id;
    if p_old is not null and (p_old -> f.id) is not distinct from v then
      continue;
    end if;
    if f.type in ('formula', 'autoId') then
      continue;
    end if;
    if public.crm_is_empty(v) or (f.type = 'yesNo' and v = 'false'::jsonb and f.required) then
      if f.required and (p_mode = 'create' or (p_old is not null and not public.crm_is_empty(p_old -> f.id))) then
        errs := errs || jsonb_build_object(f.id, f.label || ' is required');
      end if;
      continue;
    end if;
    s := case when jsonb_typeof(v) = 'string' then v #>> '{}' end;
    if f.type in ('shortText', 'longText', 'password', 'phone', 'website', 'signature', 'user', 'email', 'date', 'datetime', 'time', 'color', 'dropdown', 'radio') and s is null then
      errs := errs || jsonb_build_object(f.id, f.label || ' must be text');
      continue;
    end if;
    if f.type in ('shortText', 'longText', 'password') then
      if length(s) > 100000 then errs := errs || jsonb_build_object(f.id, f.label || ' is too long'); continue; end if;
      lim := nullif(f.config ->> 'maxLength', '')::numeric;
      if lim is not null and length(s) > lim then errs := errs || jsonb_build_object(f.id, f.label || ' must be at most ' || lim || ' characters'); continue; end if;
      lim := nullif(f.config ->> 'minLength', '')::numeric;
      if lim is not null and length(s) < lim then errs := errs || jsonb_build_object(f.id, f.label || ' must be at least ' || lim || ' characters'); continue; end if;
    elsif f.type = 'email' then
      if s !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then errs := errs || jsonb_build_object(f.id, 'Enter a valid email address'); continue; end if;
    elsif f.type in ('number', 'currency', 'percentage', 'rating') then
      if jsonb_typeof(v) <> 'number' then errs := errs || jsonb_build_object(f.id, f.label || ' must be a number'); continue; end if;
      n := (v #>> '{}')::numeric;
      lim := coalesce(nullif(f.config ->> 'min', '')::numeric, case when f.type in ('percentage', 'rating') then 0 end);
      if lim is not null and n < lim then errs := errs || jsonb_build_object(f.id, f.label || ' must be at least ' || lim); continue; end if;
      lim := coalesce(nullif(f.config ->> 'max', '')::numeric, case f.type when 'percentage' then 100 when 'rating' then 5 end);
      if lim is not null and n > lim then errs := errs || jsonb_build_object(f.id, f.label || ' must be at most ' || lim); continue; end if;
    elsif f.type in ('date', 'datetime') then
      if s !~ '^\d{4}-\d{2}-\d{2}' then errs := errs || jsonb_build_object(f.id, 'Enter a valid date'); continue; end if;
    elsif f.type = 'time' then
      if s !~ '^\d{2}:\d{2}' then errs := errs || jsonb_build_object(f.id, 'Enter a valid time'); continue; end if;
    elsif f.type = 'color' then
      if s !~ '^#[0-9a-fA-F]{6}$' then errs := errs || jsonb_build_object(f.id, 'Enter a valid colour'); continue; end if;
    elsif f.type in ('dropdown', 'radio') then
      opts := coalesce(f.config -> 'options', '[]'::jsonb);
      if not exists (select 1 from jsonb_array_elements(opts) o where o ->> 'id' = s) then errs := errs || jsonb_build_object(f.id, 'Choose one of the available options'); continue; end if;
    elsif f.type in ('multiSelect', 'checkboxes') then
      opts := coalesce(f.config -> 'options', '[]'::jsonb);
      if jsonb_typeof(v) <> 'array' or exists (select 1 from jsonb_array_elements(v) x where jsonb_typeof(x) <> 'string' or not exists (select 1 from jsonb_array_elements(opts) o where o ->> 'id' = x #>> '{}')) then
        errs := errs || jsonb_build_object(f.id, 'Contains an unknown option'); continue;
      end if;
    elsif f.type = 'tags' then
      if jsonb_typeof(v) <> 'array' or exists (select 1 from jsonb_array_elements(v) x where jsonb_typeof(x) <> 'string') then errs := errs || jsonb_build_object(f.id, f.label || ' must be a list of tags'); continue; end if;
    elsif f.type = 'yesNo' then
      if jsonb_typeof(v) <> 'boolean' then errs := errs || jsonb_build_object(f.id, f.label || ' must be yes or no'); continue; end if;
    elsif f.type in ('file', 'image', 'document') then
      if jsonb_typeof(v) <> 'array' or exists (select 1 from jsonb_array_elements(v) x where jsonb_typeof(x) <> 'object') then errs := errs || jsonb_build_object(f.id, f.label || ' must be a list of files'); continue; end if;
    elsif f.type = 'address' then
      if jsonb_typeof(v) not in ('object', 'string') then errs := errs || jsonb_build_object(f.id, f.label || ' must be an address'); continue; end if;
    elsif f.type = 'relationship' then
      single := coalesce(f.config #>> '{relation,cardinality}', 'many-to-one') in ('one-to-one', 'many-to-one');
      if (single and jsonb_typeof(v) <> 'string') or (not single and (jsonb_typeof(v) <> 'array' or exists (select 1 from jsonb_array_elements(v) x where jsonb_typeof(x) <> 'string'))) then
        errs := errs || jsonb_build_object(f.id, f.label || ' must link to ' || case when single then 'one record' else 'a list of records' end); continue;
      end if;
    end if;
    -- uniqueness, checked under a lock so two concurrent writes cannot both pass
    if f.is_unique then
      perform pg_advisory_xact_lock(hashtext(p_workspace || '|' || p_module || '|' || f.id));
      if exists (select 1 from public.crm_records r where r.workspace_id = p_workspace and r.module_id = p_module and r.id <> coalesce(p_record, '') and r.deleted_at is null and lower(r.data ->> f.id) = lower(v #>> '{}')) then
        errs := errs || jsonb_build_object(f.id, f.label || ' must be unique: this value is already used'); continue;
      end if;
    end if;
    -- pipeline rules: allowed transitions and fields required to enter a stage
    pipe := f.config -> 'pipeline';
    if s is not null and pipe is not null and jsonb_typeof(pipe) = 'object' then
      from_stage := nullif(p_old ->> f.id, '');
      if from_stage is not null and jsonb_typeof(pipe -> 'transitions') = 'object' and pipe -> 'transitions' <> '{}'::jsonb then
        allowed := coalesce(pipe -> 'transitions' -> from_stage, '[]'::jsonb);
        if not (allowed ? s) then
          errs := errs || jsonb_build_object(f.id, f.label || ': cannot move from "' || from_stage || '" to "' || s || '"'); continue;
        end if;
      end if;
      for req in select jsonb_array_elements_text(coalesce(pipe -> 'requiredFields' -> s, '[]'::jsonb)) loop
        if public.crm_is_empty(p_new -> req) then
          errs := errs || jsonb_build_object(f.id, 'To move to "' || s || '", fill in ' || coalesce((select label from public.crm_fields x where x.workspace_id = p_workspace and x.module_id = p_module and x.id = req), req)); exit;
        end if;
      end loop;
    end if;
  end loop;
  -- fields that must be unique together
  select * into m from public.crm_modules where workspace_id = p_workspace and id = p_module;
  for grp in select g from jsonb_array_elements(coalesce(m.def #> '{constraints,uniqueTogether}', '[]'::jsonb)) g loop
    if jsonb_typeof(grp) <> 'array' or jsonb_array_length(grp) = 0 then continue; end if;
    if exists (select 1 from jsonb_array_elements_text(grp) gid where public.crm_is_empty(p_new -> gid)) then continue; end if;
    if p_old is not null and not exists (select 1 from jsonb_array_elements_text(grp) gid where (p_old -> gid) is distinct from (p_new -> gid)) then continue; end if;
    perform pg_advisory_xact_lock(hashtext(p_workspace || '|' || p_module || '|' || grp::text));
    if exists (select 1 from public.crm_records r where r.workspace_id = p_workspace and r.module_id = p_module and r.id <> coalesce(p_record, '') and r.deleted_at is null
               and not exists (select 1 from jsonb_array_elements_text(grp) gid where lower((r.data -> gid)::text) is distinct from lower((p_new -> gid)::text))) then
      errs := errs || jsonb_build_object(grp ->> 0, 'This combination already exists');
    end if;
  end loop;
  return errs;
end;
$$;

-- Relationship rows follow the relationship fields of a record. A changed link must point at a live record of the target module
-- in the same workspace (unchanged legacy links are kept as they are). Returns the dangling links it skipped (migrate mode).
create or replace function public.crm_sync_relationships(p_workspace text, p_module text, p_record text, p_new jsonb, p_old jsonb, p_mode text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  f public.crm_fields;
  target_module text;
  ids text[];
  t text;
  dangling jsonb := '[]'::jsonb;
  bad text[];
begin
  for f in select * from public.crm_fields cf where cf.workspace_id = p_workspace and cf.module_id = p_module and cf.type = 'relationship' and cf.deleted_at is null loop
    if p_old is not null and (p_old -> f.id) is not distinct from (p_new -> f.id) and p_mode <> 'migrate' then
      continue;
    end if;
    target_module := f.config #>> '{relation,moduleId}';
    ids := case jsonb_typeof(p_new -> f.id)
      when 'string' then array_remove(array[p_new ->> f.id], '')
      when 'array' then array(select distinct x from jsonb_array_elements_text(p_new -> f.id) x where x <> '')
      else '{}'::text[] end;
    select coalesce(array_agg(t2), '{}') into bad from unnest(ids) t2
    where not exists (select 1 from public.crm_records r where r.workspace_id = p_workspace and r.id = t2 and r.deleted_at is null and (target_module is null or r.module_id = target_module));
    if array_length(bad, 1) > 0 then
      if p_mode = 'migrate' then
        dangling := dangling || jsonb_build_object('fieldId', f.id, 'missing', to_jsonb(bad));
        ids := array(select x from unnest(ids) x where not (x = any (bad)));
      else
        perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object(f.id, f.label || ' links to a record that does not exist in this workspace'));
      end if;
    end if;
    delete from public.crm_relationships where workspace_id = p_workspace and field_id = f.id and from_record_id = p_record;
    foreach t in array ids loop
      insert into public.crm_relationships (workspace_id, field_id, from_module_id, from_record_id, to_module_id, to_record_id)
      select p_workspace, f.id, p_module, p_record, r.module_id, r.id from public.crm_records r where r.workspace_id = p_workspace and r.id = t
      on conflict do nothing;
    end loop;
  end loop;
  return dangling;
end;
$$;

-- ---------------------------------------------------------------- record writes (the one transactional entry point)
-- p_op: create | update | delete | restore | archive | unarchive | purge. p_data on update is merged onto the stored data.
-- p_expected_version is required for everything except create. Returns the record as the caller may see it.
create or replace function public.crm_record_write(p_workspace text, p_op text, p_id text, p_module text default null, p_data jsonb default null, p_meta jsonb default null, p_expected_version bigint default null, p_mutation_id text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_user();
  perm text := case p_op when 'create' then 'records.create' when 'update' then 'records.update' when 'archive' then 'records.update' when 'unarchive' then 'records.update'
    when 'delete' then 'records.delete' when 'restore' then 'records.restore' when 'purge' then 'records.purge' end;
  r public.crm_records;
  old public.crm_records;
  m public.crm_modules;
  access jsonb;
  errs jsonb;
  new_data jsonb;
  new_meta jsonb;
  changed text[];
  k text;
  f public.crm_fields;
  stamps jsonb;
  blocker record;
  allowed_meta constant text[] := array['source', 'origin', 'attachments', 'stageEnteredAt', 'legacyCreatedBy'];
begin
  if perm is null then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('op', 'Unknown operation'));
  end if;
  perform public.crm_require_permission(p_workspace, perm);
  if p_id is null or p_id !~ '^[A-Za-z0-9_.:-]{1,120}$' then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('id', 'Invalid record id'));
  end if;
  new_meta := coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(coalesce(p_meta, '{}'::jsonb)) e where e.key = any (allowed_meta)), '{}'::jsonb);

  if p_op = 'create' then
    select * into old from public.crm_records where workspace_id = p_workspace and id = p_id;
    if found then
      -- a retried create (same caller, same mutation id) answers with what the first attempt stored
      if p_mutation_id is not null and old.created_by = uid and old.meta ->> 'mutationId' = p_mutation_id then
        return public.crm_record_json(old, public.crm_field_access(p_workspace, old.module_id, uid));
      end if;
      perform public.crm_raise('ZD409', 'id_taken', jsonb_build_object('entity', 'record', 'id', p_id, 'currentVersion', old.version));
    end if;
    select * into m from public.crm_modules where workspace_id = p_workspace and id = p_module and deleted_at is null;
    if not found then
      perform public.crm_raise('ZD404', 'module_not_found', jsonb_build_object('moduleId', p_module));
    end if;
    access := public.crm_field_access(p_workspace, p_module, uid);
    new_data := coalesce(p_data, '{}'::jsonb);
    -- formula values are computed by the app, never stored
    new_data := new_data - array(select id from public.crm_fields where workspace_id = p_workspace and module_id = p_module and type = 'formula');
    for k in select jsonb_object_keys(new_data) loop
      if coalesce(access ->> k, 'edit') <> 'edit' and not public.crm_is_empty(new_data -> k) then
        perform public.crm_raise('ZD403', 'field_forbidden', jsonb_build_object('fieldId', k), 'Your role cannot set this field.');
      end if;
    end loop;
    errs := public.crm_validate_record(p_workspace, p_module, p_id, new_data, null, 'create');
    if errs <> '{}'::jsonb then
      perform public.crm_raise('ZD422', 'validation_failed', errs);
    end if;
    stamps := '{}'::jsonb;
    for f in select * from public.crm_fields where workspace_id = p_workspace and module_id = p_module and deleted_at is null and coalesce((config #>> '{pipeline,trackTimeInStage}')::boolean, false) loop
      if not public.crm_is_empty(new_data -> f.id) then stamps := stamps || jsonb_build_object(f.id, now()); end if;
    end loop;
    if stamps <> '{}'::jsonb then new_meta := new_meta || jsonb_build_object('stageEnteredAt', stamps); end if;
    if p_mutation_id is not null then new_meta := new_meta || jsonb_build_object('mutationId', left(p_mutation_id, 120)); end if;
    insert into public.crm_records (workspace_id, id, module_id, data, meta, created_by, updated_by)
    values (p_workspace, p_id, p_module, new_data, new_meta, uid, uid) returning * into r;
    perform public.crm_sync_relationships(p_workspace, p_module, p_id, new_data, null, 'create');
    insert into public.crm_record_versions (workspace_id, record_id, version, module_id, op, data, meta, actor_id) values (p_workspace, p_id, 1, p_module, 'create', r.data, r.meta, uid);
    perform public.crm_emit(p_workspace, 'record.created', p_module, p_id, 1, uid, null, r.data, array(select jsonb_object_keys(r.data)), p_mutation_id);
    perform public.crm_feed(p_workspace, 'record', null, p_id, p_module, 1, 'create', uid);
    perform public.crm_audit(uid, p_workspace, 'record.created', 'record', p_id, p_module, 'info', 'Record created');
    return public.crm_record_json(r, access);
  end if;

  select * into old from public.crm_records where workspace_id = p_workspace and id = p_id for update;
  if not found then
    perform public.crm_raise('ZD404', 'record_not_found', jsonb_build_object('id', p_id));
  end if;
  if p_expected_version is null then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('expectedVersion', 'The version you last saw is required'));
  end if;
  if old.version <> p_expected_version then
    perform public.crm_raise('ZD409', 'version_conflict', jsonb_build_object('entity', 'record', 'id', p_id, 'currentVersion', old.version, 'expectedVersion', p_expected_version), 'Someone else changed this record. Reload it and try again.');
  end if;
  access := public.crm_field_access(p_workspace, old.module_id, uid);

  if p_op = 'update' then
    if old.deleted_at is not null then
      perform public.crm_raise('ZD409', 'record_deleted', jsonb_build_object('id', p_id), 'Restore the record before editing it.');
    end if;
    new_data := old.data || coalesce(p_data, '{}'::jsonb);
    new_data := new_data - array(select id from public.crm_fields where workspace_id = p_workspace and module_id = old.module_id and type = 'formula');
    changed := array(select e.key from jsonb_each(new_data) e where (old.data -> e.key) is distinct from e.value);
    foreach k in array changed loop
      if coalesce(access ->> k, 'edit') <> 'edit' then
        perform public.crm_raise('ZD403', 'field_forbidden', jsonb_build_object('fieldId', k), 'Your role cannot change this field.');
      end if;
    end loop;
    new_meta := old.meta || new_meta;
    if coalesce(array_length(changed, 1), 0) = 0 and new_meta = old.meta then
      return public.crm_record_json(old, access);
    end if;
    errs := public.crm_validate_record(p_workspace, old.module_id, p_id, new_data, old.data, 'update');
    if errs <> '{}'::jsonb then
      perform public.crm_raise('ZD422', 'validation_failed', errs);
    end if;
    stamps := coalesce(new_meta -> 'stageEnteredAt', '{}'::jsonb);
    for f in select * from public.crm_fields where workspace_id = p_workspace and module_id = old.module_id and deleted_at is null and config ? 'pipeline' and id = any (changed) loop
      if coalesce((f.config #>> '{pipeline,trackTimeInStage}')::boolean, false) then stamps := stamps || jsonb_build_object(f.id, now()); end if;
    end loop;
    if stamps <> '{}'::jsonb then new_meta := new_meta || jsonb_build_object('stageEnteredAt', stamps); end if;
    update public.crm_records set data = new_data, meta = new_meta, version = version + 1, updated_by = uid, updated_at = now()
    where workspace_id = p_workspace and id = p_id returning * into r;
    perform public.crm_sync_relationships(p_workspace, old.module_id, p_id, new_data, old.data, 'update');
    insert into public.crm_record_versions (workspace_id, record_id, version, module_id, op, data, meta, actor_id) values (p_workspace, p_id, r.version, r.module_id, 'update', r.data, r.meta, uid);
    if coalesce(array_length(changed, 1), 0) > 0 then
      perform public.crm_emit(p_workspace, 'record.updated', r.module_id, p_id, r.version, uid, old.data, r.data, changed, p_mutation_id);
      foreach k in array changed loop
        perform public.crm_emit(p_workspace, 'field.changed', r.module_id, p_id, r.version, uid, jsonb_build_object(k, old.data -> k), jsonb_build_object(k, r.data -> k), array[k], p_mutation_id);
      end loop;
      for f in select * from public.crm_fields where workspace_id = p_workspace and module_id = r.module_id and deleted_at is null and config ? 'pipeline' and id = any (changed) loop
        perform public.crm_emit(p_workspace, 'stage.transitioned', r.module_id, p_id, r.version, uid,
          jsonb_build_object('fieldId', f.id, 'stage', old.data -> f.id), jsonb_build_object('fieldId', f.id, 'stage', r.data -> f.id), array[f.id], p_mutation_id);
      end loop;
    end if;
    perform public.crm_feed(p_workspace, 'record', null, p_id, r.module_id, r.version, 'update', uid);
    perform public.crm_audit(uid, p_workspace, 'record.updated', 'record', p_id, r.module_id, 'info', 'Record updated', jsonb_build_object('fields', to_jsonb(changed)));
    return public.crm_record_json(r, access);
  end if;

  if p_op = 'delete' then
    if old.deleted_at is not null then
      return public.crm_record_json(old, access);
    end if;
    -- a "restrict" relationship pointing at this record blocks the delete
    select rel.from_record_id, cf.label into blocker from public.crm_relationships rel
      join public.crm_fields cf on cf.workspace_id = rel.workspace_id and cf.module_id = rel.from_module_id and cf.id = rel.field_id
      join public.crm_records src on src.workspace_id = rel.workspace_id and src.id = rel.from_record_id and src.deleted_at is null
      where rel.workspace_id = p_workspace and rel.to_record_id = p_id and cf.config #>> '{relation,deletePolicy}' = 'restrict' limit 1;
    if found then
      perform public.crm_raise('ZD409', 'restricted', jsonb_build_object('id', p_id, 'blockedBy', blocker.from_record_id, 'field', blocker.label), 'Another record still links here and its link does not allow deleting.');
    end if;
    update public.crm_records set deleted_at = now(), version = version + 1, updated_by = uid, updated_at = now() where workspace_id = p_workspace and id = p_id returning * into r;
    insert into public.crm_record_versions (workspace_id, record_id, version, module_id, op, data, meta, actor_id) values (p_workspace, p_id, r.version, r.module_id, 'delete', r.data, r.meta, uid);
    perform public.crm_emit(p_workspace, 'record.deleted', r.module_id, p_id, r.version, uid, old.data, null, '{}', p_mutation_id);
    perform public.crm_feed(p_workspace, 'record', null, p_id, r.module_id, r.version, 'delete', uid);
    perform public.crm_audit(uid, p_workspace, 'record.deleted', 'record', p_id, r.module_id, 'notice', 'Record moved to the trash');
    return public.crm_record_json(r, access);
  end if;

  if p_op = 'restore' then
    update public.crm_records set deleted_at = null, archived = false, version = version + 1, updated_by = uid, updated_at = now() where workspace_id = p_workspace and id = p_id returning * into r;
    insert into public.crm_record_versions (workspace_id, record_id, version, module_id, op, data, meta, actor_id) values (p_workspace, p_id, r.version, r.module_id, 'restore', r.data, r.meta, uid);
    perform public.crm_emit(p_workspace, 'record.restored', r.module_id, p_id, r.version, uid, null, r.data, '{}', p_mutation_id);
    perform public.crm_feed(p_workspace, 'record', null, p_id, r.module_id, r.version, 'restore', uid);
    perform public.crm_audit(uid, p_workspace, 'record.restored', 'record', p_id, r.module_id, 'notice', 'Record restored');
    return public.crm_record_json(r, access);
  end if;

  if p_op in ('archive', 'unarchive') then
    if old.archived = (p_op = 'archive') then
      return public.crm_record_json(old, access);
    end if;
    update public.crm_records set archived = (p_op = 'archive'), version = version + 1, updated_by = uid, updated_at = now() where workspace_id = p_workspace and id = p_id returning * into r;
    insert into public.crm_record_versions (workspace_id, record_id, version, module_id, op, data, meta, actor_id) values (p_workspace, p_id, r.version, r.module_id, p_op, r.data, r.meta, uid);
    perform public.crm_emit(p_workspace, 'record.archived', r.module_id, p_id, r.version, uid, jsonb_build_object('archived', old.archived), jsonb_build_object('archived', r.archived), array['archived'], p_mutation_id);
    perform public.crm_feed(p_workspace, 'record', null, p_id, r.module_id, r.version, p_op, uid);
    perform public.crm_audit(uid, p_workspace, 'record.' || p_op || 'd', 'record', p_id, r.module_id, 'info', initcap(p_op) || 'd record');
    return public.crm_record_json(r, access);
  end if;

  -- purge: permanent; relationship rows go with it (FK cascade), the history row keeps the last content for the audit trail
  insert into public.crm_record_versions (workspace_id, record_id, version, module_id, op, data, meta, actor_id) values (p_workspace, p_id, old.version + 1, old.module_id, 'purge', old.data, old.meta, uid);
  delete from public.crm_records where workspace_id = p_workspace and id = p_id;
  perform public.crm_emit(p_workspace, 'record.purged', old.module_id, p_id, old.version + 1, uid, old.data, null, '{}', p_mutation_id);
  perform public.crm_feed(p_workspace, 'record', null, p_id, old.module_id, old.version + 1, 'purge', uid);
  perform public.crm_audit(uid, p_workspace, 'record.purged', 'record', p_id, old.module_id, 'warning', 'Record permanently deleted', '{}'::jsonb, true);
  return jsonb_build_object('id', p_id, 'workspaceId', p_workspace, 'moduleId', old.module_id, 'purged', true, 'version', old.version + 1);
end;
$$;

-- the app's field list in the exact shape crm_module_json returns (so "nothing changed" can be detected)
create or replace function public.crm_normalize_fields(p_fields jsonb)
returns jsonb language sql immutable as $$
  select coalesce(jsonb_agg((e - array['id', 'name', 'label', 'type', 'required', 'unique', 'order']) || jsonb_build_object('id', e ->> 'id', 'name', coalesce(e ->> 'name', ''), 'label', e ->> 'label',
    'type', e ->> 'type', 'required', coalesce((e ->> 'required')::boolean, false), 'unique', coalesce((e ->> 'unique')::boolean, false), 'order', coalesce((e ->> 'order')::integer, (i - 1)::integer))
    order by coalesce((e ->> 'order')::integer, (i - 1)::integer), e ->> 'id'), '[]'::jsonb)
  from jsonb_array_elements(p_fields) with ordinality as t(e, i);
$$;

-- ---------------------------------------------------------------- module (schema) writes
-- p_module is the app's Module object including `fields`. p_expected_version null = create. Only a change to `counters`
-- (auto-id counters) is merged without a version check (max per counter), so two people adding records never conflict on it.
create or replace function public.crm_module_upsert(p_workspace text, p_module jsonb, p_expected_version bigint default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_workspace, 'schema.manage');
  mid text := p_module ->> 'id';
  old public.crm_modules;
  m public.crm_modules;
  new_def jsonb;
  fld jsonb;
  pos integer := 0;
  keep text[] := '{}';
  counters jsonb;
  only_counters boolean;
  fid text;
  ftype text;
  pipe jsonb;
  opt jsonb;
  opos integer;
  existed boolean;
begin
  if mid is null or mid !~ '^[A-Za-z0-9_.:-]{1,120}$' then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('id', 'Invalid module id'));
  end if;
  if coalesce(trim(p_module ->> 'name'), '') = '' then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('name', 'A module needs a name'));
  end if;
  if jsonb_typeof(coalesce(p_module -> 'fields', '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_module -> 'fields', '[]'::jsonb)) > 500 then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('fields', 'Fields must be a list of at most 500'));
  end if;
  new_def := p_module - array['id', 'workspaceId', 'name', 'kind', 'order', 'fields', 'version', 'createdAt', 'updatedAt', 'deletedAt'];
  select * into old from public.crm_modules where workspace_id = p_workspace and id = mid for update;
  existed := found;
  if existed then
    counters := coalesce(old.def -> 'counters', '{}'::jsonb);
    select coalesce(jsonb_object_agg(k, greatest(coalesce((counters ->> k)::numeric, 0), coalesce((new_def -> 'counters' ->> k)::numeric, 0))), '{}'::jsonb) into counters
    from (select jsonb_object_keys(counters) k union select jsonb_object_keys(coalesce(new_def -> 'counters', '{}'::jsonb))) keys;
    only_counters := (old.def - 'counters') = (new_def - 'counters') and old.name = p_module ->> 'name'
      and old.kind = coalesce(nullif(p_module ->> 'kind', ''), 'entity') and old.position = coalesce((p_module ->> 'order')::integer, old.position)
      and old.deleted_at is null
      and public.crm_module_json(old) -> 'fields' = public.crm_normalize_fields(coalesce(p_module -> 'fields', '[]'::jsonb));
    if only_counters then
      if counters is distinct from coalesce(old.def -> 'counters', '{}'::jsonb) then
        update public.crm_modules set def = def || jsonb_build_object('counters', counters), updated_at = now() where workspace_id = p_workspace and id = mid returning * into m;
        return public.crm_module_json(m);
      end if;
      return public.crm_module_json(old);
    end if;
    if p_expected_version is null or old.version <> p_expected_version then
      perform public.crm_raise('ZD409', 'version_conflict', jsonb_build_object('entity', 'module', 'id', mid, 'currentVersion', old.version, 'expectedVersion', p_expected_version), 'Someone else changed this module. Reload it and try again.');
    end if;
    new_def := new_def || jsonb_build_object('counters', counters);
    update public.crm_modules set name = p_module ->> 'name', kind = coalesce(nullif(p_module ->> 'kind', ''), 'entity'), position = coalesce((p_module ->> 'order')::integer, position),
      def = new_def, version = version + 1, updated_by = uid, updated_at = now(), deleted_at = null
    where workspace_id = p_workspace and id = mid returning * into m;
  else
    if p_expected_version is not null then
      perform public.crm_raise('ZD404', 'module_not_found', jsonb_build_object('moduleId', mid));
    end if;
    insert into public.crm_modules (workspace_id, id, name, kind, position, def, created_by, updated_by)
    values (p_workspace, mid, p_module ->> 'name', coalesce(nullif(p_module ->> 'kind', ''), 'entity'), coalesce((p_module ->> 'order')::integer, 0), new_def, uid, uid)
    returning * into m;
  end if;

  for fld in select * from jsonb_array_elements(coalesce(p_module -> 'fields', '[]'::jsonb)) loop
    fid := fld ->> 'id';
    ftype := fld ->> 'type';
    if fid is null or fid !~ '^[A-Za-z0-9_.:-]{1,120}$' or coalesce(trim(fld ->> 'label'), '') = '' then
      perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('fields', 'Every field needs a valid id and a label'));
    end if;
    if fid = any (keep) then
      perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('fields', 'Field ids must be unique: ' || fid));
    end if;
    keep := keep || fid;
    insert into public.crm_fields (workspace_id, module_id, id, name, label, type, required, is_unique, position, config)
    values (p_workspace, mid, fid, coalesce(fld ->> 'name', ''), fld ->> 'label', ftype, coalesce((fld ->> 'required')::boolean, false), coalesce((fld ->> 'unique')::boolean, false), coalesce((fld ->> 'order')::integer, pos),
      fld - array['id', 'name', 'label', 'type', 'required', 'unique', 'order'])
    on conflict (workspace_id, module_id, id) do update set name = excluded.name, label = excluded.label, type = excluded.type, required = excluded.required,
      is_unique = excluded.is_unique, position = excluded.position, config = excluded.config, updated_at = now(), deleted_at = null;
    pos := pos + 1;
    -- pipelines and stages follow the stage field
    pipe := fld -> 'pipeline';
    if ftype in ('dropdown', 'radio') and pipe is not null and jsonb_typeof(pipe) = 'object' then
      insert into public.crm_pipelines (workspace_id, module_id, field_id, name, track_time_in_stage)
      values (p_workspace, mid, fid, fld ->> 'label', coalesce((pipe ->> 'trackTimeInStage')::boolean, false))
      on conflict (workspace_id, module_id, field_id) do update set name = excluded.name, track_time_in_stage = excluded.track_time_in_stage, updated_at = now();
      delete from public.crm_pipeline_stages s where s.workspace_id = p_workspace and s.module_id = mid and s.field_id = fid
        and not exists (select 1 from jsonb_array_elements(coalesce(fld -> 'options', '[]'::jsonb)) o where o ->> 'id' = s.stage_id);
      opos := 0;
      for opt in select * from jsonb_array_elements(coalesce(fld -> 'options', '[]'::jsonb)) loop
        insert into public.crm_pipeline_stages (workspace_id, module_id, field_id, stage_id, label, color, position, required_fields, allowed_next)
        values (p_workspace, mid, fid, opt ->> 'id', coalesce(opt ->> 'label', ''), opt ->> 'color', opos,
          coalesce(array(select jsonb_array_elements_text(coalesce(pipe -> 'requiredFields' -> (opt ->> 'id'), '[]'::jsonb))), '{}'),
          case when jsonb_typeof(pipe -> 'transitions') = 'object' and pipe -> 'transitions' <> '{}'::jsonb then array(select jsonb_array_elements_text(coalesce(pipe -> 'transitions' -> (opt ->> 'id'), '[]'::jsonb))) end)
        on conflict (workspace_id, module_id, field_id, stage_id) do update set label = excluded.label, color = excluded.color, position = excluded.position,
          required_fields = excluded.required_fields, allowed_next = excluded.allowed_next;
        opos := opos + 1;
      end loop;
    else
      delete from public.crm_pipelines where workspace_id = p_workspace and module_id = mid and field_id = fid;
    end if;
  end loop;
  update public.crm_fields set deleted_at = now(), updated_at = now() where workspace_id = p_workspace and module_id = mid and deleted_at is null and not (id = any (keep));
  delete from public.crm_pipelines p where p.workspace_id = p_workspace and p.module_id = mid and not (p.field_id = any (keep));

  perform public.crm_emit(p_workspace, 'schema.changed', mid, mid, m.version, uid, case when existed then public.crm_module_json(old) end, public.crm_module_json(m), keep, null);
  perform public.crm_feed(p_workspace, 'module', null, mid, mid, m.version, case when existed then 'update' else 'create' end, uid);
  perform public.crm_audit(uid, p_workspace, case when existed then 'module.updated' else 'module.created' end, 'module', mid, mid, 'notice', left('Module "' || m.name || '" saved', 2000), jsonb_build_object('fields', jsonb_array_length(coalesce(p_module -> 'fields', '[]'::jsonb))));
  return public.crm_module_json(m);
end;
$$;

-- soft delete: the module and its records disappear from the app but stay recoverable (crm_module_restore)
create or replace function public.crm_module_delete(p_workspace text, p_id text, p_expected_version bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_workspace, 'schema.manage');
  old public.crm_modules;
  m public.crm_modules;
begin
  select * into old from public.crm_modules where workspace_id = p_workspace and id = p_id for update;
  if not found then
    perform public.crm_raise('ZD404', 'module_not_found', jsonb_build_object('moduleId', p_id));
  end if;
  if old.deleted_at is not null then
    return public.crm_module_json(old);
  end if;
  if p_expected_version is null or old.version <> p_expected_version then
    perform public.crm_raise('ZD409', 'version_conflict', jsonb_build_object('entity', 'module', 'id', p_id, 'currentVersion', old.version, 'expectedVersion', p_expected_version));
  end if;
  update public.crm_modules set deleted_at = now(), version = version + 1, updated_by = uid, updated_at = now() where workspace_id = p_workspace and id = p_id returning * into m;
  perform public.crm_emit(p_workspace, 'schema.changed', p_id, p_id, m.version, uid, public.crm_module_json(old), null, '{}', null);
  perform public.crm_feed(p_workspace, 'module', null, p_id, p_id, m.version, 'delete', uid);
  perform public.crm_audit(uid, p_workspace, 'module.deleted', 'module', p_id, p_id, 'warning', left('Module "' || m.name || '" deleted (recoverable)', 2000), '{}'::jsonb, true);
  return public.crm_module_json(m);
end;
$$;

create or replace function public.crm_module_restore(p_workspace text, p_id text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_workspace, 'schema.manage');
  m public.crm_modules;
begin
  update public.crm_modules set deleted_at = null, version = version + 1, updated_by = uid, updated_at = now() where workspace_id = p_workspace and id = p_id and deleted_at is not null returning * into m;
  if not found then
    perform public.crm_raise('ZD404', 'module_not_found', jsonb_build_object('moduleId', p_id));
  end if;
  perform public.crm_feed(p_workspace, 'module', null, p_id, p_id, m.version, 'restore', uid);
  perform public.crm_audit(uid, p_workspace, 'module.restored', 'module', p_id, p_id, 'notice', 'Module restored');
  return public.crm_module_json(m);
end;
$$;

-- ---------------------------------------------------------------- generic objects
create or replace function public.crm_object_permission(p_kind text, p_write boolean)
returns text language sql immutable as $$
  select case
    when not p_write then case when p_kind in ('activity', 'workflow_run') then 'records.read' else 'schema.read' end
    when p_kind = 'view' then 'views.manage'
    when p_kind in ('dashboard', 'widget', 'engine') then 'dashboards.manage'
    when p_kind in ('workflow', 'dataflow') then 'workflows.manage'
    when p_kind in ('form', 'template', 'studio') then 'schema.manage'
    when p_kind in ('settings', 'profile', 'role') then 'settings.manage'
    when p_kind = 'activity' then 'records.read'
    when p_kind = 'workflow_run' then 'workflows.run'
  end;
$$;

create or replace function public.crm_object_upsert(p_workspace text, p_kind text, p_id text, p_doc jsonb, p_expected_version bigint default null, p_module text default null, p_parent text default null, p_name text default null, p_position integer default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  perm text := public.crm_object_permission(p_kind, true);
  uid uuid;
  old public.crm_objects;
  o public.crm_objects;
begin
  if perm is null then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('kind', 'Unknown object kind'));
  end if;
  uid := public.crm_require_permission(p_workspace, perm);
  if p_id is null or p_id !~ '^[A-Za-z0-9_.:-]{1,160}$' then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('id', 'Invalid id'));
  end if;
  if p_doc is null or jsonb_typeof(p_doc) <> 'object' then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('doc', 'The document must be an object'));
  end if;
  if p_module is not null and not exists (select 1 from public.crm_modules where workspace_id = p_workspace and id = p_module) then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('moduleId', 'Unknown module'));
  end if;
  select * into old from public.crm_objects where workspace_id = p_workspace and kind = p_kind and id = p_id for update;
  if found then
    if old.doc = p_doc and old.deleted_at is null and old.module_id is not distinct from p_module and old.parent_id is not distinct from p_parent then
      return public.crm_object_json(old);
    end if;
    if p_expected_version is null or old.version <> p_expected_version then
      perform public.crm_raise('ZD409', 'version_conflict', jsonb_build_object('entity', p_kind, 'id', p_id, 'currentVersion', old.version, 'expectedVersion', p_expected_version));
    end if;
    update public.crm_objects set doc = p_doc, module_id = p_module, parent_id = p_parent, name = left(coalesce(p_name, name), 300), position = coalesce(p_position, position),
      version = version + 1, updated_by = uid, updated_at = now(), deleted_at = null
    where workspace_id = p_workspace and kind = p_kind and id = p_id returning * into o;
  else
    if p_expected_version is not null then
      perform public.crm_raise('ZD404', 'not_found', jsonb_build_object('entity', p_kind, 'id', p_id));
    end if;
    insert into public.crm_objects (workspace_id, kind, id, module_id, parent_id, name, position, doc, created_by, updated_by)
    values (p_workspace, p_kind, p_id, p_module, p_parent, left(coalesce(p_name, ''), 300), coalesce(p_position, 0), p_doc, uid, uid) returning * into o;
  end if;
  if p_kind not in ('activity', 'workflow_run') then
    perform public.crm_emit(p_workspace, 'object.changed', p_module, p_kind || ':' || p_id, o.version, uid, null, jsonb_build_object('kind', p_kind, 'id', p_id), '{}', null);
    perform public.crm_audit(uid, p_workspace, p_kind || '.saved', p_kind, p_id, p_module, 'info', left(initcap(replace(p_kind, '_', ' ')) || ' saved', 2000));
  end if;
  perform public.crm_feed(p_workspace, 'object', p_kind, p_id, p_module, o.version, case when old.id is null then 'create' else 'update' end, uid);
  return public.crm_object_json(o);
end;
$$;

create or replace function public.crm_object_delete(p_workspace text, p_kind text, p_id text, p_expected_version bigint)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  perm text := public.crm_object_permission(p_kind, true);
  uid uuid;
  old public.crm_objects;
  o public.crm_objects;
begin
  if perm is null then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('kind', 'Unknown object kind'));
  end if;
  uid := public.crm_require_permission(p_workspace, perm);
  select * into old from public.crm_objects where workspace_id = p_workspace and kind = p_kind and id = p_id for update;
  if not found then
    perform public.crm_raise('ZD404', 'not_found', jsonb_build_object('entity', p_kind, 'id', p_id));
  end if;
  if old.deleted_at is not null then
    return public.crm_object_json(old);
  end if;
  if p_expected_version is null or old.version <> p_expected_version then
    perform public.crm_raise('ZD409', 'version_conflict', jsonb_build_object('entity', p_kind, 'id', p_id, 'currentVersion', old.version, 'expectedVersion', p_expected_version));
  end if;
  update public.crm_objects set deleted_at = now(), version = version + 1, updated_by = uid, updated_at = now() where workspace_id = p_workspace and kind = p_kind and id = p_id returning * into o;
  -- a dashboard takes its widgets with it
  if p_kind = 'dashboard' then
    update public.crm_objects set deleted_at = now(), version = version + 1, updated_by = uid, updated_at = now() where workspace_id = p_workspace and kind = 'widget' and parent_id = p_id and deleted_at is null;
  end if;
  perform public.crm_emit(p_workspace, 'object.changed', o.module_id, p_kind || ':' || p_id, o.version, uid, jsonb_build_object('kind', p_kind, 'id', p_id), null, '{}', null);
  perform public.crm_feed(p_workspace, 'object', p_kind, p_id, o.module_id, o.version, 'delete', uid);
  perform public.crm_audit(uid, p_workspace, p_kind || '.deleted', p_kind, p_id, o.module_id, 'notice', left(initcap(replace(p_kind, '_', ' ')) || ' deleted', 2000));
  return public.crm_object_json(o);
end;
$$;

-- ---------------------------------------------------------------- reads
create or replace function public.crm_get_record(p_workspace text, p_id text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_workspace, 'records.read');
  r public.crm_records;
begin
  select * into r from public.crm_records where workspace_id = p_workspace and id = p_id;
  if not found then
    return null;
  end if;
  return public.crm_record_json(r, public.crm_field_access(p_workspace, r.module_id, uid));
end;
$$;

create or replace function public.crm_get_module(p_workspace text, p_id text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  m public.crm_modules;
begin
  perform public.crm_require_permission(p_workspace, 'schema.read');
  select * into m from public.crm_modules where workspace_id = p_workspace and id = p_id;
  return case when found then public.crm_module_json(m) end;
end;
$$;

create or replace function public.crm_get_object(p_workspace text, p_kind text, p_id text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  o public.crm_objects;
begin
  perform public.crm_require_permission(p_workspace, coalesce(public.crm_object_permission(p_kind, false), 'schema.read'));
  select * into o from public.crm_objects where workspace_id = p_workspace and kind = p_kind and id = p_id;
  return case when found then public.crm_object_json(o) end;
end;
$$;

-- one condition list, all must match: [{ field, op, value }]; op: equals not_equals contains not_contains greater less empty not_empty in
create or replace function public.crm_match(p_data jsonb, p_where jsonb)
returns boolean language plpgsql immutable as $$
declare
  c jsonb;
  v jsonb;
  t text;
  want text;
  ok boolean;
begin
  if p_where is null or jsonb_typeof(p_where) <> 'array' then
    return true;
  end if;
  for c in select * from jsonb_array_elements(p_where) loop
    v := p_data -> (c ->> 'field');
    t := case when v is null or jsonb_typeof(v) = 'null' then null when jsonb_typeof(v) = 'string' then v #>> '{}' else v::text end;
    want := case when jsonb_typeof(c -> 'value') = 'string' then c ->> 'value' else (c -> 'value')::text end;
    ok := case c ->> 'op'
      when 'empty' then public.crm_is_empty(v)
      when 'not_empty' then not public.crm_is_empty(v)
      when 'equals' then (jsonb_typeof(v) = 'array' and v @> jsonb_build_array(c -> 'value')) or lower(t) = lower(want)
      when 'not_equals' then not ((jsonb_typeof(v) = 'array' and v @> jsonb_build_array(c -> 'value')) or coalesce(lower(t) = lower(want), false))
      when 'contains' then (jsonb_typeof(v) = 'array' and v @> jsonb_build_array(c -> 'value')) or coalesce(position(lower(want) in lower(t)) > 0, false)
      when 'not_contains' then not ((jsonb_typeof(v) = 'array' and v @> jsonb_build_array(c -> 'value')) or coalesce(position(lower(want) in lower(t)) > 0, false))
      when 'greater' then case when jsonb_typeof(v) = 'number' and jsonb_typeof(c -> 'value') = 'number' then (v #>> '{}')::numeric > (c ->> 'value')::numeric else t > want end
      when 'less' then case when jsonb_typeof(v) = 'number' and jsonb_typeof(c -> 'value') = 'number' then (v #>> '{}')::numeric < (c ->> 'value')::numeric else t < want end
      when 'in' then jsonb_typeof(c -> 'value') = 'array' and (c -> 'value') @> jsonb_build_array(v)
      else false end;
    if not coalesce(ok, false) then
      return false;
    end if;
  end loop;
  return true;
end;
$$;

-- p_query: { search?, where?, includeDeleted?, includeArchived?, limit? (<= 500), offset?, orderBy? (field id | 'updatedAt' | 'createdAt'), desc? }
create or replace function public.crm_records_query(p_workspace text, p_module text, p_query jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_workspace, 'records.read');
  access jsonb := public.crm_field_access(p_workspace, p_module, uid);
  lim integer := least(greatest(coalesce((p_query ->> 'limit')::integer, 50), 1), 500);
  off integer := greatest(coalesce((p_query ->> 'offset')::integer, 0), 0);
  q text := nullif(trim(coalesce(p_query ->> 'search', '')), '');
  ord text := coalesce(p_query ->> 'orderBy', 'updatedAt');
  dsc boolean := coalesce((p_query ->> 'desc')::boolean, true);
  total integer;
  rows jsonb;
begin
  -- conditions on hidden fields are ignored, so a member cannot probe a value they may not see
  p_query := jsonb_set(coalesce(p_query, '{}'::jsonb), '{where}', coalesce((select jsonb_agg(c) from jsonb_array_elements(coalesce(p_query -> 'where', '[]'::jsonb)) c where coalesce(access ->> (c ->> 'field'), '') <> 'hidden'), '[]'::jsonb));
  with base as (
    select r.* from public.crm_records r
    where r.workspace_id = p_workspace and (p_module is null or r.module_id = p_module)
      and (coalesce((p_query ->> 'includeDeleted')::boolean, false) or r.deleted_at is null)
      and (coalesce((p_query ->> 'includeArchived')::boolean, true) or not r.archived)
      and exists (select 1 from public.crm_modules mm where mm.workspace_id = r.workspace_id and mm.id = r.module_id and mm.deleted_at is null)
      and (q is null or r.search @@ plainto_tsquery('simple', q) or r.id = q or exists (select 1 from jsonb_each_text(r.data) e where coalesce(access ->> e.key, '') <> 'hidden' and position(lower(q) in lower(e.value)) > 0))
      and public.crm_match(r.data, p_query -> 'where')
  )
  select count(*)::integer, coalesce((select jsonb_agg(public.crm_record_json(b, case when p_module is null then public.crm_field_access(p_workspace, b.module_id, uid) else access end))
    from (select * from base order by
      case when not dsc then case ord when 'updatedAt' then to_char(updated_at, 'YYYYMMDDHH24MISSUS') when 'createdAt' then to_char(created_at, 'YYYYMMDDHH24MISSUS') else data ->> ord end end asc nulls last,
      case when dsc then case ord when 'updatedAt' then to_char(updated_at, 'YYYYMMDDHH24MISSUS') when 'createdAt' then to_char(created_at, 'YYYYMMDDHH24MISSUS') else data ->> ord end end desc nulls last,
      id limit lim offset off) b), '[]'::jsonb)
  into total, rows from base;
  return jsonb_build_object('total', total, 'records', rows, 'limit', lim, 'offset', off);
end;
$$;

-- count / sum / avg / min / max of a field, optionally grouped by another field, over records matching p_where
create or replace function public.crm_records_aggregate(p_workspace text, p_module text, p_metric text, p_field text default null, p_group_by text default null, p_where jsonb default '[]'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_workspace, 'records.read');
  access jsonb := public.crm_field_access(p_workspace, p_module, uid);
  out jsonb;
begin
  if p_metric not in ('count', 'sum', 'avg', 'min', 'max') then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('metric', 'Use count, sum, avg, min or max'));
  end if;
  if p_metric <> 'count' and p_field is null then
    perform public.crm_raise('ZD422', 'validation_failed', jsonb_build_object('field', 'Choose the field to ' || p_metric));
  end if;
  if coalesce(access ->> p_field, '') = 'hidden' or coalesce(access ->> p_group_by, '') = 'hidden' then
    perform public.crm_raise('ZD403', 'field_forbidden', jsonb_build_object('fieldId', coalesce(p_field, p_group_by)));
  end if;
  -- a count filtered on a hidden field would reveal its values: such conditions are ignored, as in crm_records_query
  p_where := coalesce((select jsonb_agg(c) from jsonb_array_elements(case when jsonb_typeof(p_where) = 'array' then p_where else '[]'::jsonb end) c
    where coalesce(access ->> (c ->> 'field'), '') <> 'hidden'), '[]'::jsonb);
  select coalesce(jsonb_agg(jsonb_build_object('group', g, 'value', val, 'count', cnt) order by cnt desc), '[]'::jsonb) into out from (
    select case when p_group_by is null then null else coalesce(r.data ->> p_group_by, '') end g,
      count(*) cnt,
      case p_metric
        when 'count' then count(*)::numeric
        when 'sum' then sum(case when jsonb_typeof(r.data -> p_field) = 'number' then (r.data ->> p_field)::numeric end)
        when 'avg' then round(avg(case when jsonb_typeof(r.data -> p_field) = 'number' then (r.data ->> p_field)::numeric end), 4)
        when 'min' then min(case when jsonb_typeof(r.data -> p_field) = 'number' then (r.data ->> p_field)::numeric end)
        when 'max' then max(case when jsonb_typeof(r.data -> p_field) = 'number' then (r.data ->> p_field)::numeric end)
      end val
    from public.crm_records r
    where r.workspace_id = p_workspace and r.module_id = p_module and r.deleted_at is null and public.crm_match(r.data, p_where)
    group by 1
  ) agg;
  return out;
end;
$$;

-- links of one record in both directions
create or replace function public.crm_related_records(p_workspace text, p_id text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.crm_require_permission(p_workspace, 'records.read');
  return coalesce((select jsonb_agg(x) from (
    select jsonb_build_object('direction', 'out', 'fieldId', rel.field_id, 'moduleId', rel.to_module_id, 'recordId', rel.to_record_id) x
    from public.crm_relationships rel join public.crm_records t on t.workspace_id = rel.workspace_id and t.id = rel.to_record_id and t.deleted_at is null
    where rel.workspace_id = p_workspace and rel.from_record_id = p_id
    union all
    select jsonb_build_object('direction', 'in', 'fieldId', rel.field_id, 'moduleId', rel.from_module_id, 'recordId', rel.from_record_id)
    from public.crm_relationships rel join public.crm_records s on s.workspace_id = rel.workspace_id and s.id = rel.from_record_id and s.deleted_at is null
    where rel.workspace_id = p_workspace and rel.to_record_id = p_id) q), '[]'::jsonb);
end;
$$;

create or replace function public.crm_record_history(p_workspace text, p_id text, p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_workspace, 'audit.read');
begin
  return coalesce((select jsonb_agg(jsonb_build_object('version', v.version, 'op', v.op, 'actorId', v.actor_id, 'at', v.created_at,
      'data', (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) from jsonb_each(v.data) e where coalesce(public.crm_field_access(p_workspace, v.module_id, uid) ->> e.key, '') <> 'hidden'))
    order by v.version desc)
    from (select * from public.crm_record_versions where workspace_id = p_workspace and record_id = p_id order by version desc limit least(greatest(p_limit, 1), 200)) v), '[]'::jsonb);
end;
$$;

-- Everything the app needs to render one workspace. Records are paged by id (p_after = last id of the previous page).
create or replace function public.crm_snapshot(p_workspace text, p_after text default null, p_limit integer default 2000)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  uid uuid := public.crm_require_permission(p_workspace, 'schema.read');
  lim integer := least(greatest(coalesce(p_limit, 2000), 1), 5000);
  can_read boolean := public.crm_has_permission(p_workspace, 'records.read', uid);
  recs jsonb;
  last_id text;
  w public.workspaces;
begin
  select * into w from public.workspaces where id = p_workspace;
  select coalesce(jsonb_agg(public.crm_record_json(r, public.crm_field_access(p_workspace, r.module_id, uid)) order by r.id), '[]'::jsonb), max(r.id)
  into recs, last_id
  from (select x.* from public.crm_records x join public.crm_modules mm on mm.workspace_id = x.workspace_id and mm.id = x.module_id and mm.deleted_at is null
        where can_read and x.workspace_id = p_workspace and (p_after is null or x.id > p_after) order by x.id limit lim) r;
  return jsonb_build_object(
    'workspace', public.crm_workspace_json(w, uid),
    'modules', case when p_after is null then coalesce((select jsonb_agg(public.crm_module_json(m) order by m.position, m.id) from public.crm_modules m where m.workspace_id = p_workspace and m.deleted_at is null), '[]'::jsonb) end,
    'objects', case when p_after is null then coalesce((select jsonb_agg(public.crm_object_json(o) order by o.kind, o.position, o.id) from public.crm_objects o where o.workspace_id = p_workspace and o.deleted_at is null
      and (o.kind not in ('activity', 'workflow_run') or o.created_at > now() - interval '90 days')), '[]'::jsonb) end,
    'records', recs,
    'nextCursor', case when jsonb_array_length(recs) = lim then last_id end,
    'feedCursor', coalesce((select max(id) from public.crm_change_feed where workspace_id = p_workspace), 0),
    'at', now());
end;
$$;

-- changes since a change-feed position (used to catch up after a reconnect, and by realtime listeners to see what changed)
create or replace function public.crm_changes_since(p_workspace text, p_cursor bigint, p_limit integer default 500)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.crm_require_permission(p_workspace, 'workspace.read');
  return coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'entity', c.entity, 'kind', c.entity_kind, 'entityId', c.entity_id, 'moduleId', c.module_id, 'version', c.version, 'op', c.op, 'actorId', c.actor_id, 'at', c.created_at) order by c.id)
    from (select * from public.crm_change_feed where workspace_id = p_workspace and id > coalesce(p_cursor, 0) order by id limit least(greatest(p_limit, 1), 2000)) c), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------- outbox workers (service role only)
-- claim due events (one worker per row: SKIP LOCKED + a lease), then complete or fail each one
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
    'version', e.record_version, 'actorId', e.actor_user_id, 'changedFields', to_jsonb(e.changed_fields), 'after', e.after_value, 'occurredAt', e.occurred_at, 'attempts', c.attempts) order by e.occurred_at), '[]'::jsonb)
  into out from claimed c join public.genius_domain_events e on e.event_id = c.event_id;
  return out;
end;
$$;

create or replace function public.crm_outbox_complete(p_event_id text, p_ok boolean, p_error text default null, p_retry_seconds integer default 60, p_max_attempts integer default 8)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.genius_outbox set
    status = case when p_ok then 'dispatched' when attempts >= p_max_attempts then 'failed' else 'pending' end,
    dispatched_at = case when p_ok then now() end,
    last_error = case when p_ok then null else left(p_error, 500) end,
    next_attempt_at = case when p_ok then next_attempt_at else now() + make_interval(secs => p_retry_seconds * power(2, least(attempts, 6))::integer) end,
    locked_until = null, locked_by = null
  where event_id = p_event_id;
end;
$$;

-- re-verification for a worker: is the actor still an active member allowed to do this, and is the entity still at that version?
create or replace function public.crm_outbox_verify(p_event_id text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  e public.genius_domain_events;
  cur bigint;
  perm text;
begin
  select * into e from public.genius_domain_events where event_id = p_event_id;
  if not found or e.workspace_id is null then
    return jsonb_build_object('ok', false, 'reason', 'event_not_found');
  end if;
  if not exists (select 1 from public.workspaces where id = e.workspace_id and deleted_at is null) then
    return jsonb_build_object('ok', false, 'reason', 'workspace_gone');
  end if;
  perm := case when e.type like 'record.%' or e.type in ('field.changed', 'stage.transitioned') then 'records.read' else 'schema.read' end;
  if e.actor_user_id is null or not public.crm_has_permission(e.workspace_id, perm, e.actor_user_id) then
    return jsonb_build_object('ok', false, 'reason', 'actor_not_permitted');
  end if;
  if e.type like 'record.%' or e.type in ('field.changed', 'stage.transitioned') then
    select version into cur from public.crm_records where workspace_id = e.workspace_id and id = e.record_id;
    return jsonb_build_object('ok', true, 'currentVersion', cur, 'stale', cur is distinct from e.record_version, 'exists', cur is not null);
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.crm_purge_change_feed(p_keep interval default interval '14 days')
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare
  n integer;
begin
  delete from public.crm_change_feed where created_at < now() - p_keep;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ---------------------------------------------------------------- grants
do $$
declare
  f text;
begin
  -- internal building blocks: only other SECURITY DEFINER functions (and the service role) may call them
  foreach f in array array[
    'crm_raise(text, text, jsonb, text)', 'crm_emit(text, text, text, text, bigint, uuid, jsonb, jsonb, text[], text)', 'crm_feed(text, text, text, text, text, bigint, text, uuid)',
    'crm_audit(uuid, text, text, text, text, text, text, text, jsonb, boolean)', 'crm_validate_record(text, text, text, jsonb, jsonb, text)', 'crm_sync_relationships(text, text, text, jsonb, jsonb, text)',
    'crm_outbox_claim(text, integer, integer)', 'crm_outbox_complete(text, boolean, text, integer, integer)', 'crm_outbox_verify(text)', 'crm_purge_change_feed(interval)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  -- the API for signed-in users: each function checks auth.uid(), membership and permission itself
  foreach f in array array[
    'crm_record_write(text, text, text, text, jsonb, jsonb, bigint, text)', 'crm_module_upsert(text, jsonb, bigint)', 'crm_module_delete(text, text, bigint)', 'crm_module_restore(text, text)',
    'crm_object_upsert(text, text, text, jsonb, bigint, text, text, text, integer)', 'crm_object_delete(text, text, text, bigint)', 'crm_get_record(text, text)', 'crm_get_module(text, text)',
    'crm_get_object(text, text, text)', 'crm_records_query(text, text, jsonb)', 'crm_records_aggregate(text, text, text, text, text, jsonb)', 'crm_related_records(text, text)',
    'crm_record_history(text, text, integer)', 'crm_snapshot(text, text, integer)', 'crm_changes_since(text, bigint, integer)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end;
$$;
