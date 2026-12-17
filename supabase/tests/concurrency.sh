#!/usr/bin/env bash
# Parallel-session safety checks: credits and storage can never be overspent, and idempotency holds under races.
# Usage: DATABASE_URL="postgresql://postgres:<password>@<host>:5432/postgres" bash supabase/tests/concurrency.sh
# Creates one temporary user and deletes it (cascading) at the end. Use a staging project.
set -euo pipefail
: "${DATABASE_URL:?set DATABASE_URL to the Supabase direct or pooled connection string}"
command -v psql >/dev/null || { echo "psql is required"; exit 2; }
Q() { psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -qtAX -c "$1"; }
fail() { echo "FAIL: $1"; Q "delete from auth.users where id = '$UID_T'" >/dev/null || true; exit 1; }

UID_T=$(cat /proc/sys/kernel/random/uuid 2>/dev/null || uuidgen)
Q "insert into auth.users (id, email) values ('$UID_T', 'concurrency-$UID_T@example.test')" >/dev/null
trap 'Q "delete from auth.users where id = '"'"'$UID_T'"'"'" >/dev/null || true' EXIT

# --- credits: N parallel one-credit reservations may succeed at most `available` times
AVAIL=$(Q "select (get_wallet('$UID_T') ->> 'available')::int")
[ "$AVAIL" -gt 0 ] || { Q "select grant_credits('$UID_T', 5, 'admin', 'concurrency test', 'conc-$UID_T')" >/dev/null; AVAIL=$(Q "select (get_wallet('$UID_T') ->> 'available')::int"); }
echo "available credits: $AVAIL; firing 25 parallel reservations of 1 credit"
seq 1 25 | xargs -P 25 -I{} psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -qtAX -c "select reserve_credits('$UID_T', 'generation', 'conc-{}', 1)" >/dev/null
OK=$(Q "select count(*) from credit_reservations where user_id = '$UID_T' and status = 'reserved'")
RES=$(Q "select reserved from credit_wallets where user_id = '$UID_T'")
[ "$OK" -eq "$AVAIL" ] || fail "expected exactly $AVAIL reservations, got $OK"
[ "$RES" -eq "$AVAIL" ] || fail "wallet.reserved ($RES) does not match the reservations ($AVAIL)"
echo "ok: credits cannot be overspent"

# --- idempotency under a race: 15 parallel requests with the SAME key create exactly one reservation
Q "select release_credits('$UID_T', id) from credit_reservations where user_id = '$UID_T' and status = 'reserved'" >/dev/null
seq 1 15 | xargs -P 15 -I{} psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -qtAX -c "select reserve_credits('$UID_T', 'generation', 'same-key', 1)" >/dev/null
N=$(Q "select count(*) from credit_reservations where user_id = '$UID_T' and idempotency_key = 'same-key'")
[ "$N" -eq 1 ] || fail "expected one reservation for the shared key, got $N"
echo "ok: idempotency holds under races"

# --- storage: parallel uploads that each need 40% of the limit -> exactly two fit
LIMIT=$(Q "select user_storage_limit('$UID_T')")
SIZE=$(( LIMIT * 40 / 100 ))
echo "storage limit: $LIMIT bytes; firing 10 parallel uploads of $SIZE bytes"
seq 1 10 | xargs -P 10 -I{} psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -qtAX -c "select reserve_upload('$UID_T', gen_random_uuid(), 'f{}.bin', null, $SIZE)" >/dev/null
FITS=$(Q "select count(*) from user_files where owner_id = '$UID_T' and status = 'pending'")
RESB=$(Q "select reserved_bytes from storage_usage where user_id = '$UID_T'")
[ "$FITS" -eq 2 ] || fail "expected exactly 2 uploads to fit, got $FITS"
[ "$RESB" -le "$LIMIT" ] || fail "reserved bytes $RESB exceed the limit $LIMIT"
echo "ok: storage quota cannot be exceeded by concurrent uploads"
echo "PASS concurrency"
