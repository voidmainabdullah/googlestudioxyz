# SQL tests

Run these against a **throw-away or staging** Supabase project after applying every migration in `supabase/migrations`
(they roll back at the end, so they leave no data behind, but they do insert temporary rows while they run).

Run each file in the Supabase SQL editor, or with `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/<file>.sql`.
A failed check raises an exception that starts with `FAIL`; a clean run ends with `NOTICE: PASS`.

| File | Covers |
|---|---|
| `credits_schedule.sql` | free-credit schedule (signup, +24h, +48h, then none), idempotent claims, settings, as_of |
| `credits_ledger.sql` | reserve / commit / release / refund, idempotency, soonest-expiring first, expiry, no negative balance, paid grants |
| `storage_quota.sql` | quota check-and-reserve, finalize, delete, recalculation, stale reservations |
| `rls.sql` | row isolation between users, no client writes to roles/credits, owner-only configuration writes, audit log |
| `concurrency.sh` | real parallel sessions: credit reservations and uploads can never overspend (needs `psql` and `DATABASE_URL`) |

`bun run test` covers the TypeScript mirrors of this logic (`src/lib/credit*`, `storageQuota`, entitlements, billing). The SQL files
themselves were additionally run against an in-process Postgres (PGlite) during development; run them on a staging Supabase project as above.
