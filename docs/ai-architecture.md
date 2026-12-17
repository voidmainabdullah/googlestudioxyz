# AI memory, retrieval and gateway

Server-side memory and retrieval for the Geni assistant (`src/server/geni.ts`) and the Studio operate path
(`src/genius/server/handlers.ts`). Everything lives in `src/server/ai/`, is pure TypeScript with an injectable `fetch`,
and runs on the Cloudflare Worker. Gemini is the only model provider. Supabase Postgres (with pgvector) is the only store.
The browser-side memory in `src/genius/ai/user-memory.ts` is unchanged; its `looksSecret` filter is reused for redaction.

## Modules

| File | Role |
|---|---|
| `router.ts` | Deterministic intent router (English, Urdu, Roman Urdu, Hinglish). Picks a route and the stages it runs |
| `memoryRepo.ts` | The only code that talks to the `ai_*` tables. Injects `tenant_id`/`user_id` on every call, degrades to "no memory" and exposes a health flag |
| `embeddings.ts` | `gemini-embedding-001`, 768 dimensions, 1.5 s timeout, `null` on any failure |
| `retrieval.ts` | Funnel: embedding and lexical search in parallel, RRF merge to 30, rerank, top 3–5, compress, wrap as DATA |
| `reranker.ts` | `Reranker` interface plus `LocalReranker` (BM25 + term overlap + fused score + recency, weighted by source) |
| `compress.ts` | Keeps the query-relevant sentences of each passage under a token budget |
| `cache.ts` | LRU+TTL working memory, semantic answer cache (exact first, then cosine ≥ 0.92), 45 s tool cache, invalidation, `forgetCache` |
| `injection.ts` | Prompt-injection detection, neutralisation and `<<<DATA … >>>` wrapping for untrusted text |
| `tools.ts` | Tool whitelist, strict argument checks, role permission check, limit clamping, output sanitising |
| `redact.ts` | Secret redaction before anything is stored |
| `prompt.ts` | `composeSystem`: byte-static system prefix + variable suffix (prefix caching) |
| `gateway.ts` | Per-tenant rate limit and hourly token budget, per-call metrics (model, latency, TTFT, tokens), background audit |
| `metrics.ts` | Isolate-local stage timings (avg/p95), cache hit rates, counters, models used |
| `background.ts` | `runInBackground` via `waitUntil` from `cloudflare:workers`, detached promise as fallback |
| `pipeline.ts` | `planTurn` (before the model), `afterTurn` (after), `indexRecordChange`, `warmWorkingMemory`, `forgetEverything` |
| `direct.ts` | Answers lookups with no LLM call (records list plan, credits, storage, files) |
| `studio.ts` | Recall + after-turn hooks for the Studio `generate` path |
| `api.ts` | Handlers for `/api/ai-prefetch`, `/api/ai-memory` and the owner's `ai-health` view |

Routes: `src/routes/api.ai-prefetch.ts`, `src/routes/api.ai-memory.ts`; owner endpoint `GET /api/owner/ai-health`
(owner page, "AI pipeline" tab, `src/pages/owner/AiHealthSection.tsx`). Client hook: `src/hooks/useAiPrefetch.ts`.

## Request flow (Geni `message`)

1. **Auth.** `requireUser` verifies the session. The principal `{tenantId, userId}` is built from the verified user id
   only (`principalFromVerifiedUser`). Request bodies never carry a tenant id. Today a tenant is one account, so `tenantId = userId`.
2. **Route** (`classifyIntent`, under 1 ms). One of the following:
   - `crm_lookup`: no LLM. It uses the tool cache, then a direct plan or server tool.
   - `crm_action`: facts only, strong model, no answer cache.
   - `memory_recall` and `general_qa`: answer cache, full retrieval, rerank, fast model.
   - `smalltalk`: fast model, no retrieval.
3. **Exact answer cache.** Checks the isolate LRU, then `ai_qa_cache` by normalised question. This applies to cacheable routes only.
4. **Retrieval**, within a time budget:
   - It embeds the query, with a timeout, while lexical-only search runs in parallel.
   - With an embedding it runs `ai_hybrid_search`: per-table HNSW dense subqueries plus `tsvector` lexical matches, fused by RRF in SQL.
   - Server-side RRF merges the results with working-memory candidates down to 30.
   - The candidates are reranked, the top 3–5 kept and compressed to about 600 tokens.
   - The result is wrapped as `<<<DATA name="memory" trust="untrusted">>>`.
   - If the embedding fails, the semantic half is skipped and lexical results are still used.
5. **Semantic answer cache.** LRU semantic match, then `ai_cache_lookup` (cosine ≥ 0.92).
6. **Gateway.** `admit` checks the per-tenant requests/minute and tokens/hour. The call goes through the existing
   `callModel` failover chain, untouched. The system prompt is `composeSystem(SYSTEM_PROMPT, [workspace, memory, attachments])`,
   so the prefix is byte-identical across tenants.
7. **Tools.** Every step from the model passes `authorizeToolCall`, which rejects:
   - unknown tools and arguments;
   - bad argument types;
   - missing permissions for the role the browser declared.

   It also clamps `limit` and `rows`. Server tool results are cached for 45 s and sanitised.
8. **After the turn**, always in the background via `waitUntil`:
   - append both turns, append-only;
   - learn facts ("remember…", timezone, tone, aliases, meetings, preferences), which are versioned and invalidate caches when they change;
   - embed turns and facts;
   - refresh the extractive summary;
   - store the answer durably if cacheable;
   - write the audit row with route, model, latency, TTFT, tokens, cache hit and injection flags.
9. **Report** (browser tool results). Results are sanitised. Successful create/update/delete/import steps re-index the record
   as `ai_knowledge` (`record:<Module>:<id>`) and invalidate the tenant's answer and tool caches.

Studio `generate` runs steps 1, 4 (facts + full) and 8 only. The recalled block goes into `variable.memory.recalled`,
which keeps the Studio static prefix unchanged.

**Never cached:** CRM data, action plans, tool-calling turns, flagged (injection) turns, and anything that needed redaction.

## Enterprise tool → in-repo equivalent

| Enterprise component | Why it isn't used on a Worker | In-repo equivalent | Swap point |
|---|---|---|---|
| Redis (working memory, semantic cache) | no TCP sockets / extra vendor | isolate `LruTtl` + `ai_qa_cache` in Postgres | `SemanticCache` / `AnswerCache` interface in `cache.ts` |
| Qdrant / Pinecone / Weaviate | new paid vendor | pgvector HNSW + `ai_hybrid_search` (RRF) | `MemoryRepo.hybridSearch` |
| Elasticsearch / BM25 | new vendor | Postgres `tsvector` (`simple` config, multilingual) + in-process BM25 | SQL lexical branch / `bm25Scores` |
| Cohere Rerank / BGE cross-encoder | paid vendor / GPU | `LocalReranker` | `Reranker` interface in `reranker.ts` |
| OpenAI / Voyage embeddings | Gemini is the only provider | `gemini-embedding-001` @ 768 | `Embedder` type in `embeddings.ts` |
| Temporal / queues | no long-running workers | `waitUntil` background tasks, idempotent upserts | `runInBackground` in `background.ts` |
| LLM gateway (Portkey, LiteLLM, Kong AI) | extra hop/vendor | `AiGateway` + existing `callModel` failover | `gateway.ts` |
| vLLM / Kubernetes model serving | no self-hosted models | Gemini API via existing chain | n/a |
| Datadog / Prometheus | new vendor | `metrics.ts` snapshot + `ai_audit_log` | `metricsSnapshot()` |
| Lakera / prompt firewall | paid vendor | `injection.ts` patterns + DATA blocks + tool whitelist | `detectInjection` |
| Per-tenant KMS encryption | see below | redaction + RLS + service-role-only writes | `redact.ts` |

**Per-tenant encryption is not possible here.** Supabase Postgres encrypts at rest with one platform key. Per-tenant keys would need
a KMS and key-per-tenant secrets, which means new secrets and a new vendor. Encrypting columns client-side would also stop pgvector
and `tsvector` from searching them. Instead:
- secrets are redacted before storage (`redactSecrets`, which reuses `looksSecret`);
- anything that needed redaction is never cached;
- RLS limits reads to `tenant_id = auth.uid()`;
- all writes go through the service role, and every query is tenant-scoped by `MemoryRepo`.

## Database (manual step)

The migration `supabase/migrations/0300_ai_memory.sql` must be applied by hand. Open the Supabase dashboard for the project,
go to **SQL editor**, paste the whole file and run it once. It is idempotent: `if not exists` and `create or replace` throughout.

It creates:
- the `vector` extension, in the `extensions` schema;
- the tables `ai_conversations`, `ai_summaries`, `ai_facts`, `ai_knowledge`, `ai_qa_cache` and `ai_audit_log`.
  Each has `tenant_id`, `user_id`, `created_at`, `deleted_at` and `provenance`. They get RLS, HNSW and GIN indexes, and
  `ai_conversations` is append-only;
- the functions `ai_hybrid_search`, `ai_cache_lookup`, `ai_upsert_fact`, `ai_forget` and `ai_purge_expired_cache`. They are
  security definer and granted to `service_role` only.

No restart is needed. `MemoryRepo` marks the feature unmigrated for 5 minutes after it sees a missing table or function,
then probes again. The owner page's "AI pipeline" tab has a "Re-check" button that probes immediately.
Optionally, schedule `select public.ai_purge_expired_cache();` (pg_cron) to drop expired cache rows.

## Active now vs. after the migration

**Active now, with no migration needed:**
- the deterministic router and direct lookups (records list plan, credits, storage, files) with no LLM call;
- the 45 s tool cache;
- isolate working memory and the in-isolate (LRU) answer cache;
- injection detection, neutralisation and DATA wrapping; the tool whitelist, argument and permission checks; output sanitising;
- the byte-static system prompt with a variable suffix;
- the gateway rate limit, token budget and per-call metrics;
- isolate metrics on the owner page's "AI pipeline" tab;
- `/api/ai-prefetch`, which warms isolate working memory only;
- `/api/ai-memory`, which works but returns empty lists, and `forget` clears the isolate caches.

**Active once `0300_ai_memory.sql` is applied and `SUPABASE_SERVICE_ROLE_KEY` is set:**
- durable conversations, summaries and facts;
- Gemini embeddings and hybrid (dense + lexical) search. Embeddings are only requested when the repo is enabled;
- the durable semantic answer cache (`ai_qa_cache`);
- `ai_audit_log` writes and the owner page's 24 h stats;
- record indexing from `report`;
- `/api/ai-memory` list, export and forget against real data;
- Studio recall. `studioRecall` returns `null` without the service key.

## Roadmap

1. **Now:** apply the migration, then watch the owner tab for cache hit rate, p95 per stage and injection flags.
2. **Next:**
   - schedule `ai_purge_expired_cache`;
   - tune the router word lists from audit rows that were misrouted;
   - add LLM-written summaries in place of extractive ones, in the background on the fast model.
3. **Later:**
   - move the rate limit and budget to a Durable Object or Postgres counter, so they hold across isolates;
   - swap `LocalReranker` for a Gemini-scored or cross-encoder reranker behind the same interface;
   - add a real organisation/tenant model once workspaces can be shared, which only changes `principalFromVerifiedUser`.
4. **If vendors are approved:**
   - Redis/Upstash behind `AnswerCache`;
   - a hosted reranker behind `Reranker`;
   - a KMS for per-tenant envelope encryption of non-searchable columns.

## Known limits

- Rate limits, budgets, the LRU and metrics are per isolate, not global.
- `waitUntil` was only exercised through the fallback in tests and dev. It was not verified on a deployed Worker.
- Studio calls go through its own provider (`src/genius/ai/gemini.ts`, untouched), so its audit rows have no TTFT or answering model id.
- Cached and direct answers still go through the existing credit reservation. Billing behaviour is unchanged.
- Role permissions for tool checks come from the browser (`WorkspaceContext.permissions`). This is defence in depth on top of the
  browser's own `protect()`, not a server-side source of truth, because roles and CRM data live in the browser.
