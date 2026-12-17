# Moving CRM data from the browser to the database

Until now every workspace, module and record lived only in the browser's `localStorage`. The CRM database
(`supabase/migrations/0450`, `0500`, `0550`) is now the source of truth when it is reachable, and the browser copy becomes an
offline cache. This page explains how data moves, what is checked, and what never happens.

## Rules

- **Nothing is deleted from the browser.** Not before verification, not after. The local copy stays as the cache and fallback.
- **Nothing is overwritten in the database.** A migrated row that already exists is reported as "already there" or "newer in
  database", never replaced.
- **Unattributed data is never given to an account automatically.** Older versions copied plain `crm:*` keys into whichever
  account signed in first. That is gone (`adoptLegacyData` now only copies into the account-less local mode).
- **A workspace syncs only after every one of its items is found in the database.**

## Where data comes from

| Browser data | What happens |
|---|---|
| `crm:u:<userId>:*` (the signed-in account's own data) | Workspaces the server does not have are listed as "only in this browser". **Data & sync → Copy to account** migrates them. |
| Plain `crm:*` (from before accounts) | Reported as "unassigned". The person can park it in their private recovery area, then claim it into their account or discard it. |
| `crm:u:local:*` (local mode, no accounts) | Same as above: reported, parked, claimed or discarded explicitly. |

## How a migration runs (`src/crm/migration/engine.ts`)

1. **Collect.** Workspaces, modules, records and five object kinds (views, forms, dashboards, workflows, data flows) are read
   from the stores, sorted in a fixed order and cut into batches (at most 500 items or 3.5 MB each).
2. **Start.** `/api/crm-migrate` `start` creates or reopens a run keyed by user, source, device and the manifest checksum.
   Running again after a failure reopens the same run.
3. **Upload.** Each batch is sent with the sha256 of its exact JSON text; the server recomputes it and rejects a mismatch.
   Batches the server already applied (same checksum) are skipped, which is what makes **Resume** work.
4. **Link.** `finish('verifying')` connects relationship links between records from different batches and reports links
   whose target was not found.
5. **Verify.** Every item is looked up in the database (chunks of 5,000). A workspace counts as verified only if none of its
   items is missing.
6. **Report.** The result (copied / already there / newer in database per kind, conflicts, orphans, errors, missing items) is
   saved on the server and in the browser (`crm:migration:last`) and shown in the panel.
7. **Adopt.** Verified workspaces start syncing; unverified ones stay local, and running the copy again resumes.

## Sync after migration (`src/crm/sync/`)

- On sign-in the app loads a snapshot from `/api/crm` and merges it three ways (local copy, last agreed copy, server copy):
  server unchanged keeps local edits; local unchanged takes the server; both changed is a **conflict** the person resolves
  (Keep mine / Use server copy). Nothing is overwritten silently.
- Local edits are pushed with the version they were based on; a `409 version_conflict` becomes a conflict, not an overwrite.
- Realtime: a Supabase channel on `crm_change_feed` per workspace triggers a catch-up from the last cursor; a 15-second poll
  covers a dropped channel.
- If the database is unreachable or not migrated (`503 database_not_ready`, `setup_required`) the app switches to local mode
  with a banner; offline errors retry with backoff.

What syncs: workspaces, modules, records, views, forms, dashboards, workflows and data flows. What stays in the browser:
settings, users and roles, activity log, workflow runs, templates, engine and Studio state.

## Recovery area

Parking sends the raw keys with a checksum (`/api/crm-migrate` `quarantine`), then confirms the item is in `recovery.list`
before marking it parked locally. **Claim** re-checks the checksum and migrates the parked workspaces as they are (items keep
their own workspace; source `recovery`, never overwriting), then marks the entry claimed, recorded against the person's Home
workspace, only when verification found every item. **Discard** marks it discarded on the server; the browser keys
are left untouched.

## Operator checklist

1. Apply `0450_workspaces.sql`, `0500_crm_data.sql`, `0550_crm_migration.sql`.
2. Confirm `crm_change_feed` is in the `supabase_realtime` publication (0500 adds it).
3. Set the variables in [ENV.md](./ENV.md).
4. Open the app signed in: the banner shows workspaces only in this browser; open **Data & sync** and copy them.
