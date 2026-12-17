# Genius intelligence layer

One Genius Core, one execution path. The pieces below plug into it; none is a second orchestrator.

| Piece | Where | What it does |
|---|---|---|
| Multilingual decomposition | `src/genius/core/decompose.ts` (`normalizeClause`) | Roman Urdu, Urdu and Hinglish clauses are mapped to English instruction words and their verb moved first before the agent rules run. Each agent still receives the person's own words. |
| MemStrata ledger | `supabase/migrations/0850_memstrata.sql`, `src/genius/memory/memstrata.ts`, `src/server/genius/ledger.ts` | Append-only, bi-temporal facts (valid time and transaction time) with provenance. Service-role only; membership is checked by the server first. Applied plans write what now exists (`recordAppliedPlan`). |
| Clean-Restart context | `src/genius/context/cleanRestart.ts`, `src/server/genius/contextual.ts` | Per-task, per-agent context bundle: relevant turns only, workspace cut to the task, ledger truth as data, task checkpoint. Old turns stay stored; they are not sent. |
| Multi-batch planning | `src/genius/core/batches.ts` | `planCoreBatched` asks only for what is still missing, round by round, each round checked. `splitIntoBatches` + `applyInBatches` cut a plan into dependency-ordered batches with a resumable checkpoint. |
| Tracing | `src/genius/observability/tracing.ts` | Langfuse-compatible trace, span, generation and score events. No prompts or record data unless `LANGFUSE_CAPTURE_CONTENT=1`, and e-mails and phones are always masked. |

## Configuration

- Tracing is off until `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are set (`LANGFUSE_BASE_URL` defaults to `https://cloud.langfuse.com`).
- The ledger is used when `SUPABASE_SERVICE_ROLE_KEY` is set and migration 0850 is applied.

## Status

Verified by automated tests: ledger contract on memory and on Postgres (PGlite), append-only guard, access control, context pruning and budget, checkpoint and rehydrate, batch splitting, resume and round checking, tracing payloads and Langfuse request shape, Roman Urdu decomposition.

Not verified here: a live Langfuse project, a live Gemini model, the ledger on a real Supabase project, and batched application through the Cloudflare Workflows or Temporal runtimes (`applyInBatches` is wired to the execution layer through its `runBatch` port; the inline approval path still applies the whole approved plan in dependency layers).

## Semantic tool routing and the ReAct loop

| Piece | Where | What it does |
|---|---|---|
| Semantic Tool Registry | `src/genius/agent/registry.ts` | Every ability described by purpose, use-cases and examples, never by trigger words. Availability depends on app state (no automations: no "simulate"; Discuss Only or no permission: nothing that changes anything). |
| Tool discovery | `src/genius/agent/retriever.ts` | BM25 over the descriptions (messages normalised from Roman Urdu / Urdu / Hinglish), optionally blended with an embedding score. Orders the menu; never decides. |
| ReAct loop | `src/genius/agent/react.ts` | Reason, act, observe, repeat. Arguments validated per tool, errors returned to the model, parallel read-only calls, repeat detection, hard step limit, tools that change things are proposals, never run. |
| Router | `src/genius/agent/router.ts`, kind `route` | The model picks the ability from the menu (after looking at app state with read-only tools if it needs to). Wired into `sendToStudio`; the keyword rules are the fallback when the router cannot answer. `genius.semanticRouting = 0` turns it off. |
