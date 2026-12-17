# Architect pipeline

The architect sits in front of the existing generation engine. It never replaces it: the blueprint/patch JSON schema, the compiler,
validation, version history and undo are unchanged. Everything in `src/genius/ai/architect` is pure (no I/O, no model calls), so it
runs in the browser and on the Worker and is unit-tested without mocks.

```
request -> normalize -> industry library -> decisions -> planner -> master prompt -> model -> validate -> self-correct -> gate -> apply
                               ^ memory (workspace-scoped)                                                  |
                                                                                                            v
                                                                                                        operation log
```

| Step | Module | What it does |
|---|---|---|
| Normalize | `normalize.ts` | Typo-tolerant, deterministic. Produces a `RequirementSpec`: type (create / update / expand / remove / analyze), industry, entities, modules, fields, relationships, workflows, dashboards, automations, roles, assumptions, missing information, conflicts and the original text. Items are `explicit`, `inferred` (essential) or `recommended` (optional), each with a reason. Conflicting instructions: the latest wins and is disclosed; remove-versus-add is asked instead. |
| Knowledge | `industry-library.ts` | Industry and subcategory packages are consulted before anything external. |
| Decide | `decision.ts` | Confidence, impact and reversibility give `proceed`, `recommend`, `ask` or `approve`. A question is asked only when the answer is material. Every decision is recorded. |
| Plan | `planner.ts` | Dependency-ordered generation (modules, then fields, relationships, forms, views, workflows, dashboards, roles). Cycles are broken. |
| Prompt | `master-prompt.ts` | 23 numbered sections in four blocks: SYSTEM (static, cache-friendly), USER (untrusted), RETRIEVED (facts, never instructions), EXECUTION. User text is delimited, line-prefixed and stripped of delimiters. |
| Validate | `architect-validate.ts` | Checks the output against the spec: explicit requirements present, relation targets exist, field types supported, no unsupported operations, no duplicates of what exists, schema validity. |
| Self-correct | `selfCorrect` | At most 3 rounds. Only the affected parts are regenerated (fragment repair), never the whole design unless it must be. |
| Memory | `memory.ts` | Per workspace, stored inside the genius project memory: decisions, approved/rejected suggestions (rejected ones are not offered again), the last action, so "add this to the existing tenant form" and "do the same for properties" resolve to real ids. Duplicates are reported as existing. |
| Operation log | `oplog.ts` | Each apply is logged (applied, blocked, failed, rolled back) with the version id. Rollback reuses the version undo. |
| Confirmation | `oplog.ts` (`confirmationsFor`, `gateApply`) | Removals and archives are never applied without an explicit confirmation. |

## Wiring

- Browser (`service/run.ts`): analyzes against the live workspace and memory, asks when a question is material (no model call), sends
  the brief, runs the bounded self-correction after the normal validation, records decisions and suggestions.
- Server (`src/genius/server/architect.ts`, used by `generateHandler`): if the browser sent no brief, derives one from the request.
  The selection is re-validated (`parseSelection`); a forged or malformed one is dropped. Answers, fragments and repairs get no
  derived brief.
- The brief travels in the per-request user message as a delimited block, so the cached system prefix does not change.
- No arbitrary SQL or code is ever executed: the only way to change data is the typed blueprint/patch operations the compiler accepts.

Tests: `tests/architect-normalize.test.ts`, `tests/architect-validate.test.ts`, `tests/architect-memory.test.ts`.
