# Execution runtimes

- LangGraph.js (`src/genius/plan/graph.ts`): classify -> read | plan -> approval -> execute. Routing only; mutations go through injected services.
- DAG (`src/genius/plan/dag.ts`): validation, cycle detection, layered parallel execution, blocking, verify, truthful report.
- Metrics (`src/genius/plan/metrics.ts`): documented formulas. Late counts as attended. No partial payments. No assumed currency.
- Provider routing (`src/server/execution/provider.ts`): one runtime per run, keyed by (workspace, idempotency key).
- PGMQ (`supabase/migrations/0650_*.sql`, `src/server/execution/queue.ts`): NOT applied to any database yet.
- Temporal (`services/temporal-worker`): `npm i && npm test` (needs network once to fetch the dev server). `npm start` needs ZEDUE_SERVICE_TOKEN, TEMPORAL_ADDRESS.
- Cloudflare Workflows (`infra/cloudflare-workflows`): separate Worker. Copy outside this repo's `.wrangler` redirect to run `wrangler dev --local`.
## Request path (UI to database)
`ChatPanel` -> `sendToStudio` (opt-in: `localStorage['genius.serverExecution']='1'`; questions and read-only never enter it) -> `POST /api/genius-execute`:
LangGraph classify -> model proposes typed ops (`propose.ts`, validated, references checked) -> DAG -> `awaiting_approval` (card shows ops and dependencies, nothing changed)
-> user approves: UI sends the exact ops + plan hash -> `approveRun` (membership, permissions, canonical hash, `execution_runs` row, audit) -> ONE runtime -> per-action grant checks -> `CrmRepository` (as the approving user) -> read-back -> persisted statuses -> truthful report. Workflows are always created disabled; nothing is published.

## Delegated authorization
- Bootstrap token (`grants.ts`): HS256, 10 min, claim-only, bound to run/workspace/user/plan hash, single use (`zedue_run_claim` records the jti atomically). Carries no user credential.
- Machine identity (`ZEDUE_SERVICE_TOKEN`) authenticates `/api/genius-runs` (claim | action | finish). It alone does nothing: every call is checked against the persisted grant (approval state, expiry, plan hash, stored-plan tamper check, claimed, action in plan, dependencies done, the user's CURRENT permissions).
- Action content always comes from the stored plan, never from the request. The runtimes hold ids and the plan hash only.
- The server acts as the user by minting a 60-second Supabase JWT in-process (`SUPABASE_JWT_SECRET`), so RLS and membership checks still apply. It is never stored or sent to a runtime.

## Environment
`EXECUTION_SIGNING_SECRET` (32+), `ZEDUE_SERVICE_TOKEN` (32+), `SUPABASE_JWT_SECRET`, `GENIUS_RUNTIME` (inline | cloudflare_workflows | temporal; default inline),
`GENIUS_PROVIDER_CLOUDFLARE=1` + `CF_WORKFLOWS_URL`, `GENIUS_PROVIDER_TEMPORAL=1` + `TEMPORAL_STARTER_URL`. A runtime is enabled only with its flag AND url AND token; otherwise runs go inline and say so.
Temporal worker: `ZEDUE_BASE_URL`, `ZEDUE_SERVICE_TOKEN`, `TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE`, `TEMPORAL_API_KEY`. `npm run start` (worker), `npm run starter` (HTTP starter for the Cloudflare-hosted app).
Cloudflare Worker: secret `ZEDUE_SERVICE_TOKEN`, var `ZEDUE_BASE_URL`; `wrangler deploy` from `infra/cloudflare-workflows` (outside any repo `.wrangler` redirect).
Migrations to apply in order on Supabase: 0650 (applied by you) then 0700 (NOT applied anywhere yet).

## Queue
Webhook persists the verified event; `payment_webhook_events_outbox` enqueues; `POST /api/queue-drain` (CRON_SECRET) consumes through `zedue_dequeue/ack/dead_letter`.
`BILLING_ASYNC_PROCESSING=1` only once a scheduler calls the drain. Retry delay is the fixed 30 s visibility timeout. Not tested against a real PGMQ database in this environment.

## Checkpoints
`RpcCheckpointSaver` (`src/genius/plan/checkpointer.ts`) stores graph state via service-role RPCs in `genius_checkpoints`; threads are `<workspaceId>:<id>` and a workspace is required. Used by `/api/genius-execute`.
