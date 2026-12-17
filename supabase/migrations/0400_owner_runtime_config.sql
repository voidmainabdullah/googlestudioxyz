-- GeniCRM 0400: owner-managed runtime configuration (Gemini, Whop and other application-managed settings).
-- Idempotent and additive. Requires 0001 (auth.users).
--
-- Values are sealed by the server with AES-256-GCM (random 96-bit nonce, key derived with HKDF from INTEGRATIONS_ENCRYPTION_KEY,
-- which lives only in the Worker environment, never in this database). The config key name is bound to each ciphertext as
-- additional authenticated data, so a value cannot be moved to another key. enc_key_id names the bootstrap key that sealed it.
--
-- Both tables are server-only: RLS is on, there are no client policies and every grant to anon/authenticated is revoked.
-- The server writes with the service-role key after verifying the owner. Changes go through owner_runtime_config_apply(),
-- which applies a whole batch in one transaction and writes the audit rows in that same transaction.

create table if not exists public.owner_runtime_config_versions (
  id uuid primary key default gen_random_uuid(),
  config_key text not null check (config_key ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  version integer not null check (version > 0),
  status text not null check (status in ('pending', 'active', 'retired', 'failed', 'discarded')),
  value_enc text,
  enc_key_id text check (enc_key_id is null or enc_key_id ~ '^[a-f0-9]{8,16}$'),
  fingerprint text check (fingerprint is null or fingerprint ~ '^[a-f0-9]{8,32}$'),
  is_secret boolean not null default true,
  batch_id uuid,
  note text check (note is null or length(note) <= 200),
  test_ok boolean,
  test_message text check (test_message is null or length(test_message) <= 300),
  tested_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  retired_at timestamptz,
  unique (config_key, version),
  check (status = 'discarded' or value_enc is not null)
);
create unique index if not exists owner_runtime_config_one_active on public.owner_runtime_config_versions (config_key) where status = 'active';
create index if not exists owner_runtime_config_key_idx on public.owner_runtime_config_versions (config_key, version desc);
alter table public.owner_runtime_config_versions enable row level security;
revoke all on public.owner_runtime_config_versions from public, anon, authenticated;

create table if not exists public.owner_runtime_config_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users (id) on delete set null,
  actor_email text,
  action text not null check (action ~ '^[a-z][a-z_]{1,39}$'),
  config_key text check (config_key is null or config_key ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  version integer,
  batch_id uuid,
  outcome text not null default 'ok' check (outcome in ('ok', 'failed', 'rejected')),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists owner_runtime_config_audit_created_idx on public.owner_runtime_config_audit (created_at desc);
create index if not exists owner_runtime_config_audit_key_idx on public.owner_runtime_config_audit (config_key, created_at desc);
alter table public.owner_runtime_config_audit enable row level security;
revoke all on public.owner_runtime_config_audit from public, anon, authenticated;

create or replace function public.owner_runtime_config_audit_append_only()
returns trigger language plpgsql as $$
begin
  raise exception 'owner_runtime_config_audit is append-only';
end;
$$;
drop trigger if exists owner_runtime_config_audit_no_update on public.owner_runtime_config_audit;
create trigger owner_runtime_config_audit_no_update before update or delete on public.owner_runtime_config_audit
  for each row execute function public.owner_runtime_config_audit_append_only();

-- Applies every item or none. Items: { key, op: set | stage | activate | deactivate | discard, expected_active?, version_id?,
-- value_enc?, enc_key_id?, fingerprint?, is_secret?, note?, test_ok?, test_message? }.
-- expected_active (the id of the version the caller saw as active, '' for none) makes a stale write fail with version_conflict.
create or replace function public.owner_runtime_config_apply(p_actor uuid, p_actor_email text, p_action text, p_batch uuid, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  it jsonb;
  k text;
  op text;
  cur_id uuid;
  tgt_id uuid;
  v integer;
  results jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 100 then
    raise exception 'bad_batch';
  end if;
  perform pg_advisory_xact_lock(hashtext('owner_runtime_config'));

  for it in select value from jsonb_array_elements(p_items) loop
    k := it->>'key';
    op := it->>'op';
    if k is null or k !~ '^[A-Z][A-Z0-9_]{1,63}$' then raise exception 'bad_key'; end if;

    cur_id := null;
    select id into cur_id from public.owner_runtime_config_versions where config_key = k and status = 'active';
    if it ? 'expected_active' and coalesce(cur_id::text, '') <> coalesce(it->>'expected_active', '') then
      raise exception 'version_conflict:%', k;
    end if;

    tgt_id := null;
    v := null;
    if op in ('set', 'stage') then
      if coalesce(it->>'value_enc', '') = '' then raise exception 'missing_value:%', k; end if;
      select coalesce(max(version), 0) + 1 into v from public.owner_runtime_config_versions where config_key = k;
      if op = 'set' and cur_id is not null then
        update public.owner_runtime_config_versions set status = 'retired', retired_at = now() where id = cur_id;
      end if;
      insert into public.owner_runtime_config_versions
        (config_key, version, status, value_enc, enc_key_id, fingerprint, is_secret, batch_id, note, test_ok, test_message, tested_at, created_by, activated_at)
      values
        (k, v, case when op = 'set' then 'active' else 'pending' end, it->>'value_enc', it->>'enc_key_id', it->>'fingerprint',
         coalesce((it->>'is_secret')::boolean, true), p_batch, it->>'note', (it->>'test_ok')::boolean, left(it->>'test_message', 300),
         case when it ? 'test_ok' then now() end, p_actor, case when op = 'set' then now() end)
      returning id into tgt_id;
    elsif op = 'activate' then
      select id, version into tgt_id, v from public.owner_runtime_config_versions
        where id = (it->>'version_id')::uuid and config_key = k and status in ('pending', 'retired', 'failed') and value_enc is not null;
      if tgt_id is null then raise exception 'not_activatable:%', k; end if;
      if cur_id is not null then
        update public.owner_runtime_config_versions set status = 'retired', retired_at = now() where id = cur_id;
      end if;
      update public.owner_runtime_config_versions set status = 'active', activated_at = now(), retired_at = null where id = tgt_id;
    elsif op = 'deactivate' then
      if cur_id is null then raise exception 'nothing_active:%', k; end if;
      update public.owner_runtime_config_versions set status = 'retired', retired_at = now() where id = cur_id returning id, version into tgt_id, v;
    elsif op = 'discard' then
      update public.owner_runtime_config_versions set status = 'discarded', value_enc = null, retired_at = coalesce(retired_at, now())
        where id = (it->>'version_id')::uuid and config_key = k and status in ('pending', 'retired', 'failed')
        returning id, version into tgt_id, v;
      if tgt_id is null then raise exception 'not_discardable:%', k; end if;
    else
      raise exception 'bad_op';
    end if;

    insert into public.owner_runtime_config_audit (actor_id, actor_email, action, config_key, version, batch_id, outcome, detail)
    values (p_actor, p_actor_email, p_action, k, v, p_batch, 'ok', jsonb_build_object('op', op, 'fingerprint', it->>'fingerprint', 'test_ok', it->'test_ok'));

    results := results || jsonb_build_object('key', k, 'op', op, 'id', tgt_id, 'version', v);
  end loop;
  return results;
end;
$$;
revoke all on function public.owner_runtime_config_apply(uuid, text, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.owner_runtime_config_apply(uuid, text, text, uuid, jsonb) to service_role;
