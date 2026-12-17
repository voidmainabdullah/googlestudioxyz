-- GeniCRM 0300: tenant-aware durable AI memory, hybrid retrieval, semantic answer cache and AI audit log.
-- Idempotent and non-destructive. Requires 0001 (set_updated_at). Needs the pgvector extension (enabled below).
--
-- Tenancy: tenant_id is the VERIFIED Supabase user id of the workspace owner (the server derives it from the access token,
-- never from request input); user_id is the person inside that tenant (today the same id). Every table is written ONLY by the
-- server with the service-role key (src/server/ai/memoryRepo.ts), which always adds `tenant_id = <verified id>` to every
-- query. Clients get read access to their own rows at most (RLS `tenant_id = auth.uid()`), never insert/update/delete.
-- deleted_at is a soft delete; public.ai_forget() is the hard purge behind "right to forget".

create extension if not exists vector with schema extensions;

-- ---------------------------------------------------------------- raw conversation turns (append-only)
create table if not exists public.ai_conversations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references auth.users (id) on delete cascade,
  user_id uuid not null,
  conversation_ref text,
  role text not null check (role in ('user', 'assistant', 'system', 'tool')),
  content text not null check (length(content) <= 20000),
  embedding extensions.vector(768),
  fts tsvector generated always as (to_tsvector('simple', coalesce(content, ''))) stored,
  provenance jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists ai_conversations_tenant_idx on public.ai_conversations (tenant_id, user_id, created_at desc);
create index if not exists ai_conversations_fts_idx on public.ai_conversations using gin (fts);
create index if not exists ai_conversations_embedding_idx on public.ai_conversations using hnsw (embedding extensions.vector_cosine_ops);
alter table public.ai_conversations enable row level security;
revoke insert, update, delete on public.ai_conversations from anon, authenticated;
drop policy if exists ai_conversations_select_own on public.ai_conversations;
create policy ai_conversations_select_own on public.ai_conversations for select to authenticated using (tenant_id = auth.uid() and deleted_at is null);

-- a stored turn is never rewritten: only its embedding (background indexing) and deleted_at (soft delete) may change
create or replace function public.ai_conversations_append_only()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.content is distinct from old.content or new.role is distinct from old.role or new.tenant_id is distinct from old.tenant_id
     or new.user_id is distinct from old.user_id or new.created_at is distinct from old.created_at then
    raise exception 'ai_conversations is append-only';
  end if;
  return new;
end;
$$;
drop trigger if exists ai_conversations_append_only on public.ai_conversations;
create trigger ai_conversations_append_only before update on public.ai_conversations for each row execute function public.ai_conversations_append_only();

-- ---------------------------------------------------------------- rolling conversation summaries
create table if not exists public.ai_summaries (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references auth.users (id) on delete cascade,
  user_id uuid not null,
  conversation_ref text,
  summary text not null check (length(summary) <= 8000),
  turn_count integer not null default 0,
  embedding extensions.vector(768),
  fts tsvector generated always as (to_tsvector('simple', coalesce(summary, ''))) stored,
  provenance jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists ai_summaries_tenant_idx on public.ai_summaries (tenant_id, user_id, updated_at desc);
create index if not exists ai_summaries_fts_idx on public.ai_summaries using gin (fts);
create index if not exists ai_summaries_embedding_idx on public.ai_summaries using hnsw (embedding extensions.vector_cosine_ops);
alter table public.ai_summaries enable row level security;
revoke insert, update, delete on public.ai_summaries from anon, authenticated;
drop policy if exists ai_summaries_select_own on public.ai_summaries;
create policy ai_summaries_select_own on public.ai_summaries for select to authenticated using (tenant_id = auth.uid() and deleted_at is null);
drop trigger if exists ai_summaries_set_updated_at on public.ai_summaries;
create trigger ai_summaries_set_updated_at before update on public.ai_summaries for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- user facts and preferences (versioned, with provenance)
create table if not exists public.ai_facts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references auth.users (id) on delete cascade,
  user_id uuid not null,
  kind text not null check (kind ~ '^[a-z_]{2,24}$'),
  key text not null check (length(key) between 1 and 80),
  text text not null check (length(text) between 1 and 400),
  version integer not null default 1,
  source text not null default 'conversation' check (source in ('conversation', 'user_edit', 'studio', 'import', 'system')),
  confidence real not null default 0.6 check (confidence >= 0 and confidence <= 1),
  embedding extensions.vector(768),
  fts tsvector generated always as (to_tsvector('simple', coalesce(key, '') || ' ' || coalesce(text, ''))) stored,
  provenance jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create unique index if not exists ai_facts_live_key_idx on public.ai_facts (tenant_id, user_id, kind, key) where deleted_at is null;
create index if not exists ai_facts_tenant_idx on public.ai_facts (tenant_id, user_id, updated_at desc);
create index if not exists ai_facts_fts_idx on public.ai_facts using gin (fts);
create index if not exists ai_facts_embedding_idx on public.ai_facts using hnsw (embedding extensions.vector_cosine_ops);
alter table public.ai_facts enable row level security;
revoke insert, update, delete on public.ai_facts from anon, authenticated;
drop policy if exists ai_facts_select_own on public.ai_facts;
create policy ai_facts_select_own on public.ai_facts for select to authenticated using (tenant_id = auth.uid() and deleted_at is null);
drop trigger if exists ai_facts_set_updated_at on public.ai_facts;
create trigger ai_facts_set_updated_at before update on public.ai_facts for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- knowledge snippets (CRM record digests, notes, KB)
create table if not exists public.ai_knowledge (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references auth.users (id) on delete cascade,
  user_id uuid not null,
  ref text not null check (length(ref) between 1 and 200),
  title text not null default '' check (length(title) <= 200),
  body text not null check (length(body) <= 8000),
  source text not null default 'kb' check (source in ('kb', 'record', 'note', 'file', 'studio')),
  embedding extensions.vector(768),
  fts tsvector generated always as (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(body, ''))) stored,
  provenance jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (tenant_id, user_id, ref)
);
create index if not exists ai_knowledge_tenant_idx on public.ai_knowledge (tenant_id, user_id, updated_at desc);
create index if not exists ai_knowledge_fts_idx on public.ai_knowledge using gin (fts);
create index if not exists ai_knowledge_embedding_idx on public.ai_knowledge using hnsw (embedding extensions.vector_cosine_ops);
alter table public.ai_knowledge enable row level security;
revoke insert, update, delete on public.ai_knowledge from anon, authenticated;
drop policy if exists ai_knowledge_select_own on public.ai_knowledge;
create policy ai_knowledge_select_own on public.ai_knowledge for select to authenticated using (tenant_id = auth.uid() and deleted_at is null);
drop trigger if exists ai_knowledge_set_updated_at on public.ai_knowledge;
create trigger ai_knowledge_set_updated_at before update on public.ai_knowledge for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------- semantic answer cache (server only, short TTL)
create table if not exists public.ai_qa_cache (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references auth.users (id) on delete cascade,
  user_id uuid not null,
  route text not null check (route in ('general_qa', 'memory_recall')),
  question text not null check (length(question) <= 4000),
  question_norm text not null check (length(question_norm) <= 4000),
  embedding extensions.vector(768),
  answer text not null check (length(answer) <= 20000),
  expires_at timestamptz not null,
  hit_count integer not null default 0,
  provenance jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (tenant_id, user_id, question_norm)
);
create index if not exists ai_qa_cache_tenant_idx on public.ai_qa_cache (tenant_id, user_id, expires_at);
create index if not exists ai_qa_cache_embedding_idx on public.ai_qa_cache using hnsw (embedding extensions.vector_cosine_ops);
alter table public.ai_qa_cache enable row level security;
revoke all on public.ai_qa_cache from anon, authenticated;

-- ---------------------------------------------------------------- AI audit log (what was asked, what was retrieved, what ran)
create table if not exists public.ai_audit_log (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references auth.users (id) on delete cascade,
  user_id uuid not null,
  surface text not null default 'geni' check (surface in ('geni', 'studio', 'prefetch', 'memory')),
  route text,
  query text check (length(query) <= 4000),
  retrieved_ids text[] not null default '{}',
  model text,
  latency_ms integer,
  ttft_ms integer,
  stage_ms jsonb not null default '{}'::jsonb,
  tokens_in integer,
  tokens_out integer,
  cache_hit boolean not null default false,
  outcome text not null default 'ok' check (outcome in ('ok', 'error', 'cached', 'direct', 'blocked', 'rate_limited')),
  flags text[] not null default '{}',
  provenance jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists ai_audit_log_tenant_idx on public.ai_audit_log (tenant_id, created_at desc);
create index if not exists ai_audit_log_created_idx on public.ai_audit_log (created_at desc);
alter table public.ai_audit_log enable row level security;
revoke insert, update, delete on public.ai_audit_log from anon, authenticated;
drop policy if exists ai_audit_log_select_own on public.ai_audit_log;
create policy ai_audit_log_select_own on public.ai_audit_log for select to authenticated using (tenant_id = auth.uid() and deleted_at is null);

-- ---------------------------------------------------------------- hybrid search: dense (HNSW) + full text, fused with RRF
-- Every branch filters tenant_id AND user_id AND deleted_at is null. p_embedding may be null: the search is then lexical only.
create or replace function public.ai_hybrid_search(p_tenant uuid, p_user uuid, p_query text, p_embedding extensions.vector(768), p_k integer default 30)
returns table (id uuid, source text, content text, created_at timestamptz, dense_rank bigint, text_rank bigint, score double precision)
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  n integer := least(greatest(coalesce(p_k, 30), 1), 100);
  tsq tsquery;
begin
  if p_tenant is null or p_user is null then
    raise exception 'ai_hybrid_search needs a tenant and a user';
  end if;
  -- OR of the query's words, so a passage that shares some of them still ranks (closest to BM25 recall)
  select to_tsquery('simple', string_agg(quote_literal(t.lexeme), ' | ')) into tsq from unnest(to_tsvector('simple', coalesce(p_query, ''))) as t;
  return query
  with dense_raw as (
    (select f.id, f.embedding <=> p_embedding as dist from public.ai_facts f
      where p_embedding is not null and f.tenant_id = p_tenant and f.user_id = p_user and f.deleted_at is null and f.embedding is not null
      order by f.embedding <=> p_embedding limit n)
    union all
    (select s.id, s.embedding <=> p_embedding from public.ai_summaries s
      where p_embedding is not null and s.tenant_id = p_tenant and s.user_id = p_user and s.deleted_at is null and s.embedding is not null
      order by s.embedding <=> p_embedding limit n)
    union all
    (select k.id, k.embedding <=> p_embedding from public.ai_knowledge k
      where p_embedding is not null and k.tenant_id = p_tenant and k.user_id = p_user and k.deleted_at is null and k.embedding is not null
      order by k.embedding <=> p_embedding limit n)
    union all
    (select c.id, c.embedding <=> p_embedding from public.ai_conversations c
      where p_embedding is not null and c.tenant_id = p_tenant and c.user_id = p_user and c.deleted_at is null and c.embedding is not null
      order by c.embedding <=> p_embedding limit n)
  ),
  dense as (select d.id, row_number() over (order by d.dist) as r from dense_raw d),
  docs as (
    select f.id, 'fact'::text as src, f.text as body, f.updated_at as at, f.fts from public.ai_facts f where f.tenant_id = p_tenant and f.user_id = p_user and f.deleted_at is null
    union all
    select s.id, 'summary'::text, s.summary, s.updated_at, s.fts from public.ai_summaries s where s.tenant_id = p_tenant and s.user_id = p_user and s.deleted_at is null
    union all
    select k.id, 'knowledge'::text, case when k.title <> '' then k.title || ': ' || k.body else k.body end, k.updated_at, k.fts from public.ai_knowledge k where k.tenant_id = p_tenant and k.user_id = p_user and k.deleted_at is null
    union all
    select c.id, 'conversation'::text, c.content, c.created_at, c.fts from public.ai_conversations c where c.tenant_id = p_tenant and c.user_id = p_user and c.deleted_at is null
  ),
  lex as (
    select d.id, row_number() over (order by ts_rank_cd(d.fts, tsq) desc) as r
    from docs d where tsq is not null and d.fts @@ tsq
    order by ts_rank_cd(d.fts, tsq) desc limit n
  )
  select d.id, d.src, d.body, d.at, dense.r, lex.r,
         coalesce(1.0 / (60 + dense.r), 0)::double precision + coalesce(1.0 / (60 + lex.r), 0)::double precision as score
  from docs d
  left join dense on dense.id = d.id
  left join lex on lex.id = d.id
  where dense.id is not null or lex.id is not null
  order by 7 desc, 4 desc
  limit n;
end;
$$;
revoke all on function public.ai_hybrid_search(uuid, uuid, text, extensions.vector, integer) from public, anon, authenticated;
grant execute on function public.ai_hybrid_search(uuid, uuid, text, extensions.vector, integer) to service_role;

-- ---------------------------------------------------------------- semantic cache lookup (cosine >= threshold, not expired)
create or replace function public.ai_cache_lookup(p_tenant uuid, p_user uuid, p_embedding extensions.vector(768), p_min_similarity double precision default 0.92)
returns table (id uuid, question text, answer text, similarity double precision)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare hit record;
begin
  if p_tenant is null or p_user is null or p_embedding is null then return; end if;
  select c.id, c.question, c.answer, 1 - (c.embedding <=> p_embedding) as sim into hit
  from public.ai_qa_cache c
  where c.tenant_id = p_tenant and c.user_id = p_user and c.deleted_at is null and c.expires_at > now() and c.embedding is not null
  order by c.embedding <=> p_embedding
  limit 1;
  if hit.id is null or hit.sim < p_min_similarity then return; end if;
  update public.ai_qa_cache set hit_count = hit_count + 1 where ai_qa_cache.id = hit.id and ai_qa_cache.tenant_id = p_tenant;
  return query select hit.id, hit.question, hit.answer, hit.sim::double precision;
end;
$$;
revoke all on function public.ai_cache_lookup(uuid, uuid, extensions.vector, double precision) from public, anon, authenticated;
grant execute on function public.ai_cache_lookup(uuid, uuid, extensions.vector, double precision) to service_role;

-- ---------------------------------------------------------------- versioned fact upsert
create or replace function public.ai_upsert_fact(p_tenant uuid, p_user uuid, p_kind text, p_key text, p_text text, p_source text default 'conversation', p_confidence real default 0.6, p_provenance jsonb default '{}'::jsonb)
returns table (id uuid, version integer, changed boolean)
language plpgsql
security definer
set search_path = public
as $$
declare cur record;
begin
  if p_tenant is null or p_user is null then raise exception 'ai_upsert_fact needs a tenant and a user'; end if;
  select f.id, f.text, f.version into cur from public.ai_facts f
  where f.tenant_id = p_tenant and f.user_id = p_user and f.kind = p_kind and f.key = p_key and f.deleted_at is null
  for update;
  if cur.id is null then
    return query insert into public.ai_facts as f (tenant_id, user_id, kind, key, text, source, confidence, provenance)
      values (p_tenant, p_user, p_kind, p_key, p_text, p_source, p_confidence, coalesce(p_provenance, '{}'::jsonb))
      returning f.id, f.version, true;
  elsif cur.text is distinct from p_text then
    return query update public.ai_facts as f set text = p_text, version = f.version + 1, source = p_source, confidence = p_confidence, embedding = null,
        provenance = coalesce(p_provenance, '{}'::jsonb) || jsonb_build_object('previous_version', cur.version)
      where f.id = cur.id and f.tenant_id = p_tenant
      returning f.id, f.version, true;
  else
    return query update public.ai_facts as f set confidence = least(1, greatest(f.confidence, p_confidence) + 0.05)
      where f.id = cur.id and f.tenant_id = p_tenant
      returning f.id, f.version, false;
  end if;
end;
$$;
revoke all on function public.ai_upsert_fact(uuid, uuid, text, text, text, text, real, jsonb) from public, anon, authenticated;
grant execute on function public.ai_upsert_fact(uuid, uuid, text, text, text, text, real, jsonb) to service_role;

-- ---------------------------------------------------------------- right to forget: hard purge of one person's AI memory
create or replace function public.ai_forget(p_tenant uuid, p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare c1 integer; c2 integer; c3 integer; c4 integer; c5 integer; c6 integer;
begin
  if p_tenant is null or p_user is null then raise exception 'ai_forget needs a tenant and a user'; end if;
  delete from public.ai_conversations where tenant_id = p_tenant and user_id = p_user; get diagnostics c1 = row_count;
  delete from public.ai_summaries where tenant_id = p_tenant and user_id = p_user; get diagnostics c2 = row_count;
  delete from public.ai_facts where tenant_id = p_tenant and user_id = p_user; get diagnostics c3 = row_count;
  delete from public.ai_knowledge where tenant_id = p_tenant and user_id = p_user; get diagnostics c4 = row_count;
  delete from public.ai_qa_cache where tenant_id = p_tenant and user_id = p_user; get diagnostics c5 = row_count;
  delete from public.ai_audit_log where tenant_id = p_tenant and user_id = p_user; get diagnostics c6 = row_count;
  return jsonb_build_object('conversations', c1, 'summaries', c2, 'facts', c3, 'knowledge', c4, 'cache', c5, 'audit', c6);
end;
$$;
revoke all on function public.ai_forget(uuid, uuid) from public, anon, authenticated;
grant execute on function public.ai_forget(uuid, uuid) to service_role;

-- expired cache rows are disposable
create or replace function public.ai_purge_expired_cache()
returns void language sql security definer set search_path = public as $$
  delete from public.ai_qa_cache where expires_at < now() - interval '1 hour';
$$;
revoke all on function public.ai_purge_expired_cache() from public, anon, authenticated;
grant execute on function public.ai_purge_expired_cache() to service_role;
