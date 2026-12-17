-- MemStrata: a bi-temporal, append-only ledger of what Genius knows about a workspace (schema decisions, requirements,
-- preferences, integration state), with provenance.
--
-- Two time axes on every fact:
--   valid time        (valid_from, valid_to)       when the fact is true in the world / the project
--   transaction time  (recorded_from, recorded_to) when the ledger believed it
-- A fact is never edited or deleted. A change closes the old row's transaction time (recorded_to) and appends new rows, so
-- "what is true now", "what was true on 3 March" and "what did we believe on 3 March about 1 March" are all answerable.
-- Written only by the server (service role), which checks workspace membership first. Idempotent.

create table if not exists public.memstrata_facts (
  id uuid primary key default gen_random_uuid(),
  workspace_id text not null,
  subject text not null check (length(subject) between 1 and 200),
  predicate text not null check (length(predicate) between 1 and 100),
  kind text not null default 'fact' check (kind in ('fact', 'requirement', 'decision', 'preference', 'schema', 'integration')),
  value jsonb not null,
  valid_from timestamptz not null,
  valid_to timestamptz,
  recorded_from timestamptz not null default clock_timestamp(),
  recorded_to timestamptz,
  supersedes uuid references public.memstrata_facts (id),
  source text not null default 'genius' check (source in ('user', 'genius', 'system', 'import')),
  source_ref text,
  actor text,
  confidence numeric(3, 2) not null default 1 check (confidence >= 0 and confidence <= 1),
  check (valid_to is null or valid_to > valid_from),
  check (recorded_to is null or recorded_to >= recorded_from)
);
create index if not exists memstrata_facts_key_idx on public.memstrata_facts (workspace_id, subject, predicate, valid_from);
create index if not exists memstrata_facts_current_idx on public.memstrata_facts (workspace_id, kind) where recorded_to is null;
alter table public.memstrata_facts enable row level security;
revoke all on public.memstrata_facts from anon, authenticated;

-- append-only: the only change a stored row may ever undergo is closing its transaction time, once
create or replace function public.memstrata_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'memstrata_facts is append-only';
  end if;
  if old.recorded_to is not null
     or new.recorded_to is null
     or (to_jsonb(new) - 'recorded_to') is distinct from (to_jsonb(old) - 'recorded_to') then
    raise exception 'memstrata_facts is append-only: a row may only have its transaction time closed, once';
  end if;
  return new;
end;
$$;
drop trigger if exists memstrata_facts_guard on public.memstrata_facts;
create trigger memstrata_facts_guard before update or delete on public.memstrata_facts for each row execute function public.memstrata_guard();

create or replace function public.memstrata_row_json(f public.memstrata_facts)
returns jsonb language sql immutable as $$
  select jsonb_build_object('id', f.id, 'workspaceId', f.workspace_id, 'subject', f.subject, 'predicate', f.predicate, 'kind', f.kind, 'value', f.value,
    'validFrom', f.valid_from, 'validTo', f.valid_to, 'recordedFrom', f.recorded_from, 'recordedTo', f.recorded_to, 'supersedes', f.supersedes,
    'source', f.source, 'sourceRef', f.source_ref, 'actor', f.actor, 'confidence', f.confidence);
$$;

-- Assert that, from p_valid_from on, (subject, predicate) has p_value. The facts it overlaps are closed in transaction time and
-- re-appended truncated to end where the new one starts, so the earlier truth stays answerable. Asserting what is already true
-- from that moment changes nothing (safe to repeat).
create or replace function public.memstrata_assert(p_workspace text, p_subject text, p_predicate text, p_value jsonb, p_kind text default 'fact', p_valid_from timestamptz default null,
  p_source text default 'genius', p_source_ref text default null, p_actor text default null, p_confidence numeric default 1)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  vf timestamptz := coalesce(p_valid_from, clock_timestamp());
  cur public.memstrata_facts;
  old public.memstrata_facts;
  nf public.memstrata_facts;
  supersedes_id uuid;
begin
  if p_value is null then raise exception 'memstrata_assert: value required'; end if;
  perform pg_advisory_xact_lock(hashtext(p_workspace || '|' || p_subject || '|' || p_predicate));
  select * into cur from public.memstrata_facts
    where workspace_id = p_workspace and subject = p_subject and predicate = p_predicate and recorded_to is null
      and valid_from <= vf and (valid_to is null or valid_to > vf) order by valid_from desc limit 1;
  if found and cur.value = p_value and cur.valid_to is null then
    return public.memstrata_row_json(cur);
  end if;
  supersedes_id := cur.id;
  for old in
    select * from public.memstrata_facts
    where workspace_id = p_workspace and subject = p_subject and predicate = p_predicate and recorded_to is null
      and (valid_to is null or valid_to > vf) for update
  loop
    update public.memstrata_facts set recorded_to = clock_timestamp() where id = old.id;
    if old.valid_from < vf then
      insert into public.memstrata_facts (workspace_id, subject, predicate, kind, value, valid_from, valid_to, supersedes, source, source_ref, actor, confidence)
      values (old.workspace_id, old.subject, old.predicate, old.kind, old.value, old.valid_from, vf, old.id, old.source, old.source_ref, old.actor, old.confidence);
    end if;
  end loop;
  insert into public.memstrata_facts (workspace_id, subject, predicate, kind, value, valid_from, supersedes, source, source_ref, actor, confidence)
  values (p_workspace, p_subject, p_predicate, p_kind, p_value, vf, supersedes_id, p_source, p_source_ref, p_actor, coalesce(p_confidence, 1))
  returning * into nf;
  return public.memstrata_row_json(nf);
end;
$$;

-- From p_valid_from on, (subject, predicate) is no longer true. History is kept.
create or replace function public.memstrata_retract(p_workspace text, p_subject text, p_predicate text, p_valid_from timestamptz default null, p_source text default 'genius', p_source_ref text default null, p_actor text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  vf timestamptz := coalesce(p_valid_from, clock_timestamp());
  old public.memstrata_facts;
  n integer := 0;
begin
  perform pg_advisory_xact_lock(hashtext(p_workspace || '|' || p_subject || '|' || p_predicate));
  for old in
    select * from public.memstrata_facts
    where workspace_id = p_workspace and subject = p_subject and predicate = p_predicate and recorded_to is null
      and (valid_to is null or valid_to > vf) for update
  loop
    update public.memstrata_facts set recorded_to = clock_timestamp() where id = old.id;
    n := n + 1;
    if old.valid_from < vf then
      insert into public.memstrata_facts (workspace_id, subject, predicate, kind, value, valid_from, valid_to, supersedes, source, source_ref, actor, confidence)
      values (old.workspace_id, old.subject, old.predicate, old.kind, old.value, old.valid_from, vf, old.id, p_source, coalesce(p_source_ref, old.source_ref), coalesce(p_actor, old.actor), old.confidence);
    end if;
  end loop;
  return jsonb_build_object('retracted', n);
end;
$$;

-- What is true at p_valid_at, as the ledger knew it at p_known_at (null = as it knows it now).
create or replace function public.memstrata_query(p_workspace text, p_subject text default null, p_predicate text default null, p_valid_at timestamptz default null, p_known_at timestamptz default null, p_kind text default null, p_limit integer default 200)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(public.memstrata_row_json(f) order by f.subject, f.predicate), '[]'::jsonb)
  from (
    select * from public.memstrata_facts f
    where f.workspace_id = p_workspace
      and (p_subject is null or f.subject = p_subject) and (p_predicate is null or f.predicate = p_predicate) and (p_kind is null or f.kind = p_kind)
      and f.valid_from <= coalesce(p_valid_at, clock_timestamp()) and (f.valid_to is null or f.valid_to > coalesce(p_valid_at, clock_timestamp()))
      and ((p_known_at is null and f.recorded_to is null) or (p_known_at is not null and f.recorded_from <= p_known_at and (f.recorded_to is null or f.recorded_to > p_known_at)))
    order by f.subject, f.predicate limit least(greatest(p_limit, 1), 1000)
  ) f;
$$;

-- every row ever recorded for a key, oldest belief first
create or replace function public.memstrata_history(p_workspace text, p_subject text, p_predicate text default null)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(public.memstrata_row_json(f) order by f.recorded_from, f.valid_from), '[]'::jsonb)
  from public.memstrata_facts f
  where f.workspace_id = p_workspace and f.subject = p_subject and (p_predicate is null or f.predicate = p_predicate);
$$;

do $$
declare fn text;
begin
  foreach fn in array array[
    'memstrata_assert(text, text, text, jsonb, text, timestamptz, text, text, text, numeric)',
    'memstrata_retract(text, text, text, timestamptz, text, text, text)',
    'memstrata_query(text, text, text, timestamptz, timestamptz, text, integer)',
    'memstrata_history(text, text, text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', fn);
    execute format('grant execute on function public.%s to service_role', fn);
  end loop;
end $$;
