# Field-level Data Flow engine: status

Status as of 14 Dec 2026. Each requirement is one of:

- **verified**: covered by a passing automated test that runs the real code path (PGlite is a real Postgres running the real migrations and RPCs).
- **integrated-untested**: wired into the production path, but only exercised up to the boundary (no test against real Supabase / HTTP with a session).
- **blocked**: cannot be done or checked in this sandbox.
- **not done**: not implemented.

Test files: `tests/dataflow-engine.test.ts` (21, engine in memory), `tests/sql/dataflow.test.ts` (9, migration + engine + outbox on Postgres),
`tests/dataflow-genius.test.ts` (30, orchestrator routing), `tests/sql/dataflow-genius.test.ts` (6, Genius ops and read-only agents on Postgres),
`tests/dataflow-engine-mapping.test.ts` (15, canvas mapping to engine definition), `tests/sql/dataflow-canvas-adapter.test.ts` (13, canvas adapter through the real `/api/dataflow` handler, migration and outbox on Postgres),
`tests/dataflow-canvas.test.tsx` (27, canvas UI; 2 of them on the server adapter).
Full suite (14 Dec 2026, after the canvas wiring): 1825 tests passed and 3 skipped in 124 passing files; 1 suite failed to load. The one suite that fails to load, `tests/sql/temporal-real-e2e.test.ts`, cannot find `@temporalio/testing` under `services/temporal-worker`; that is unrelated to data flows and was failing before this work. `tests/redesign.test.ts` now expects the current dark theme (sidebar `#1e1e1e`, main `#181818`, divider `#2b2b2b`) and passes.
`bunx tsc --noEmit` is clean for the whole project, including `src/builders/DataFlow`, `src/engine/dataflow` and the tests.

## Where things are

| Area | Files |
|---|---|
| Engine (pure, no I/O) | `src/engine/dataflow/` (`types`, `expr`, `catalog`, `coerce`, `definition`, `validate`, `executor`, `memory`) |
| Database | `supabase/migrations/0750_dataflow.sql` |
| Server adapters | `src/server/dataflow/` (`ports`, `service`, `outbox`, `http`), route `src/routes/api.dataflow.ts` |
| Record-update hook | `src/server/crm/outbox.ts` (`beforeDeliver`), `src/routes/api.crm-outbox.ts` |
| Canvas adapter | `src/builders/DataFlow/model/adapter.tsx` (`createRemoteAdapter`, local fallback), `src/builders/DataFlow/model/engineMapping.ts` (canvas mapping to engine definition), `src/builders/DataFlow/DataFlowEngineProvider.tsx` (used by the Data Flow page and the module Data Flow tabs) |
| Genius | `src/genius/plan/capabilities.ts`, `src/genius/plan/graph.ts`, `src/server/genius/{schemaOps,propose,execute,capabilityAgents,catalogTools,dataTools}.ts`, `src/genius/tools/registry.ts`, `src/routes/api.genius-execute.ts` |

## Part A: engine

| Requirement | Status | Notes |
|---|---|---|
| Mappings keyed by stable field ids (source, target, relationship path, trigger, conditions, value/dropdown map, null handling, conflict policy, enabled, version) | verified | `DataFlowDefinition`; strict zod `DataFlowInput`; new flows are always disabled |
| Typed, safe expression engine (no `eval`) | verified | Tokenizer and parser, static type check, size/depth limits, ROLLUP; type errors are rejected on save |
| Pipeline: detect, validate, resolve, conditions, compute, authorize, apply through `CrmRepository`, verify by read-back, run log | verified | `DataFlowExecutor.handle`; production writes go through `CrmRepository.writeRecord` as the activating user |
| Direct, conditional and dropdown (value map) mapping | verified | Subscriptions.Payment Status maps to Subscribers.Subscription Status (Paid / Unpaid / Renewal Paused) purely from configuration, through the real outbox on Postgres |
| Missing target and multiple targets | verified | `onMissingTarget` (skip/fail) and `onMultipleTargets` (all/first/fail); `maxTargets` cap |
| Type incompatibility | verified | Static check on save (422 `flow_invalid`) and runtime coercion errors (dead letter) |
| Formulas and roll-ups | verified | Expressions, and ROLLUP with sum/avg/min/max/count and a filter |
| Idempotency, duplicates, out-of-order events | verified | SQL claim table and per-record watermark (`crm_dataflow_claim`); the executor always computes from the current record |
| Event versioning | verified | `schemaVersion` is checked against `SUPPORTED_EVENT_VERSIONS` |
| Max cascade depth, loop prevention, cycle rejection | verified | Correlation-chain hash, depth limit, and `validateWithGraph` rejects cycles when a flow is saved or activated |
| Failure isolation | verified | One failing flow does not stop the others |
| Retries and dead letter | verified (memory and SQL functions) / integrated-untested (scheduler) | Exponential backoff up to 5 attempts. `retryDataflows` runs after each `/api/crm-outbox` drain, but the cron that calls that route was not exercised |
| No-op detection and dry run | verified | A dry run writes nothing, claims nothing and logs nothing (checked on Postgres) |
| Hooked into the record-update path via the existing outbox | verified (drain) / integrated-untested (route) | `drainOutbox({ beforeDeliver })` is tested on Postgres. The `/api/crm-outbox` route wiring needs `SUPABASE_JWT_SECRET`; without it, events for workspaces with active flows stay queued |
| Old target recomputed when a path link or roll-up member is relinked | verified | Migration `0800_dataflow_relink.sql` makes outbox events carry the previous values of the changed fields; `DataFlowExecutor.removedTargets` recomputes the target a record moved away from as well as the new one. `tests/sql/dataflow-relink.test.ts` (7 tests, Postgres through the real outbox): old total removed, copied value cleared only when no other item feeds it, and a value someone else changed is not overwritten |
| PGMQ queue (0650) path | blocked | PGMQ is not available in PGlite; only the outbox-table path is tested |

## Part B: database

| Requirement | Status | Notes |
|---|---|---|
| Migration with RLS matching the workspace policies | verified | All 0750 tables have RLS enabled and anon/authenticated privileges revoked. Reads use `crm_has_permission` (`schema.read`, or `audit.read` for runs). Claims and watermarks are service-role only |
| Versioning, history and restore of flows | verified | Append-only `crm_dataflow_versions`; an edit bumps the version and disables the flow; restoring creates a new disabled version |
| Field deletion: impact preview (flows, forms, views, formulas, automations, dashboards) | verified | `DataFlowService.impact`; also shown on the Genius approval card through `previewSchemaOps` |
| Structural change undo / restore | verified | A snapshot is taken before deletion. Undo re-inserts the field at its old position, and stored values come back. Dependent flows are listed for reactivation but are **not** re-enabled automatically |
| Applied to a real Supabase project | blocked | Not deployed, by instruction (no publish/deploy) |

## Part C: Genius

| Requirement | Status | Notes |
|---|---|---|
| Schema catalogue server tools that respect permissions | verified (SQL permission layer) / integrated-untested (tool loop) | 7 read-only tools (`catalog_*`, `field_impact`, `dataflow_runs`, `test_dataflow`) registered in the tool registry and executed in `dataTools` as the user. The model tool loop itself was not run (no model key) |
| Analyze / Update / Struct / Test / Verify as nodes of the one existing orchestrator | verified | `classifyCapability` plus the `capability_read` and `integration_check` nodes in `buildGenius`. Update and Struct go through `make_plan`, then approval, then execute. Behaviour without capability agents is unchanged (tested) |
| Read-only Summary / Analytics / Report / Full report agents | verified | They run on `readOnlyRepo`, which refuses any non-read RPC before it reaches the database (tested on Postgres). The answers come from the existing data assistant; its model output was not tested (no model key) |
| Integration agent: checks connection and scopes before acting, and requires approval | verified (graph) / integrated-untested (real connections) | Blocked when the integration is not connected or is missing scopes; otherwise planned and held for approval. The route reads `integration_connections` through `getConnection` |
| Automations disabled until explicitly activated, through the same engine | verified | `dataflow.create` always stores a disabled flow. `dataflow.activate` is a separate, high-risk op that needs `workflows.manage` and `records.update`; a viewer gets 403 |
| `field.delete` as an approved op with impact preview and undo | verified | Snapshot, dependent flows deactivated, read-back check; idempotent on re-run |
| Proposer (model) produces the new ops | integrated-untested | The prompt and unknown-module/field checks were extended; the model was not called |
| `/api/dataflow` and `/api/genius-execute` over HTTP with a signed-in user | integrated-untested | Both routes load on the dev server and return 401 without a session; no authenticated requests were made |

## Part D: Data Flow canvas

The field mappings drawn on the canvas (`/data-flow`, and the Data Flow tab of a module and of the module builder) are now engine definitions in `crm_dataflows`, read and written through `POST /api/dataflow` as the signed-in member.

| Requirement | Status | Notes |
|---|---|---|
| Canvas mappings persist to the database-backed definitions | verified (handler + Postgres) / integrated-untested (browser with a session) | `createRemoteAdapter` keeps a synchronous in-memory copy for the canvas, applies each write optimistically, sends it in order per mapping, and replaces it with what the server returns. Tested through the real `handleDataFlow`, migration 0750 and the outbox; the browser `fetch` with a Supabase session was not exercised |
| Drafts stay disabled until explicit activation | verified | Creating, saving and restoring always store a disabled version. Only “Save & activate” or the inspector switch calls `activate`, as a separate request with the version just stored. A saved draft does not run on record updates (checked through the outbox); editing an active mapping switches it off until it is activated again |
| Version history and restore | verified | The History tab lists the stored versions (`crm_dataflow_versions`); restore creates a new disabled version |
| Preview / dry run | verified | The local preview stays. In addition, “Test in engine” dry-runs the current (possibly unsaved) settings on up to 5 stored source records through the server engine: real path, coercion and conflict policy, nothing written |
| Run log | verified | Engine runs (`crm_dataflow_runs`: applied, skipped, retry, dead letter) appear in the inspector and in the workspace Run log, next to this session's canvas activity. Reading them needs `audit.read`; without it only the session activity is shown |
| Optimistic concurrency | verified | Every write sends `expectedVersion`; a 409 shows “Someone else changed this mapping” and reloads the stored version |
| localStorage only as fallback | verified | When the first read fails (Supabase not configured, offline, signed out, no permission), the canvas uses browser storage and shows a warning with the reason. Mappings already in browser storage are **not** copied to the server |
| Canvas settings the engine has no exact equivalent for | verified | Kept in the definition's `description` behind a `zedue-canvas:v1` tag so they come back unchanged. “Only fill empty targets” runs as the engine's `keep_existing`, “Newest change wins” as `overwrite`. Transforms run as engine expressions. Flows created elsewhere (Genius) keep their expressions, conditions and path unless that part is changed on the canvas |

Canvas behaviour that now follows the engine:

- A mapping between two different modules needs a relationship field linking them (either direction); otherwise the connection is refused with that explanation. Same-module mappings write the same record.
- The engine refuses some connections the canvas allows, for example a dropdown copied into a dropdown whose options do not match. The connection stays on the canvas marked **Error** and is stored on the first save that passes (for example after adding a value mapping).
- A value mapping and a transformation cannot be combined in one mapping.
- On the server, a source value with no value-mapping entry is skipped (the engine warns which options are unmapped). The local preview still passes such values through unchanged, so the preview and the engine can differ there; “Test in engine” shows what the engine will do.
- Module-level automations (the “New automation” flows, `DataFlowLink`) are unchanged: they still run in the browser through `src/services/dataFlowEngine.ts`.

## Not done / known limitations

- **Old-target recompute on relink is not done** (see Part A). When a source record is moved to a different linked record, the previously linked target keeps the value the flow last wrote.
- **The PGMQ queue path (0650) is untested.** PGMQ is not available in PGlite; only the outbox-table path is tested.
- **No model key in this sandbox.** The Genius proposer and the model tool loop were not run; only their routing, validation and permission layers are tested.
- **No signed-in browser QA.** The preview redirects to sign-in and there are no test credentials here, so the canvas was not clicked through against a live Supabase project. The UI was tested in jsdom (including the server adapter with a fake `/api/dataflow`), and the adapter end to end against the real handler on Postgres. `/api/dataflow` on the dev server returns 401 without a session.
- The `/api/crm-outbox` drain that runs active flows needs `SUPABASE_JWT_SECRET` and a cron calling the route; neither was exercised here.
- Mappings saved in browser storage before this change are not migrated to the database.
- Dry-run overlay queries are approximate for records that become newly linked during a simulated cascade.
- The 0750 migration redefines `crm_outbox_claim` so it also returns `correlationId`. Any later migration that redefines that function must keep the field.
