-- Storage quota: atomic check-and-reserve, finalize, delete, recalculation, plan-driven limit.
begin;
do $$
declare
  u uuid := gen_random_uuid();
  f1 uuid := gen_random_uuid();
  f2 uuid := gen_random_uuid();
  f3 uuid := gen_random_uuid();
  r jsonb;
  v_limit bigint;
  s jsonb;
begin
  update free_credit_settings set enabled = false;
  insert into auth.users (id, email) values (u, 'storage@example.test');
  v_limit := user_storage_limit(u);
  assert v_limit = (select storage_bytes from plans where is_free), 'limit comes from the free plan';
  assert v_limit = 1073741824, 'Free Forever default is 1 GB (unless the owner changed it)';

  r := reserve_upload(u, f1, 'a b.png', 'image/png', 600000000);
  assert (r ->> 'ok')::boolean, 'first upload fits: ' || r::text;
  assert (r ->> 'object_path') like u::text || '/' || f1::text || '/a_b.png', 'object path is scoped to the user folder';
  r := reserve_upload(u, f2, 'big.bin', null, 600000000);
  assert not (r ->> 'ok')::boolean and (r ->> 'code') = 'quota_exceeded', 'second upload would exceed 1 GB while the first is reserved';

  perform finalize_upload(u, f1);
  s := get_storage(u);
  assert (s ->> 'used_bytes')::bigint = 600000000 and (s ->> 'remaining_bytes')::bigint = v_limit - 600000000, 'usage updated after finalize';
  assert (finalize_upload(u, f1) ->> 'duplicate')::boolean, 'finalize is idempotent';

  r := reserve_upload(u, f3, 'ok.bin', null, v_limit - 600000000);
  assert (r ->> 'ok')::boolean, 'exactly filling the remainder is allowed';
  perform abort_upload(u, f3);
  assert (get_storage(u) ->> 'used_bytes')::bigint = 600000000, 'an aborted upload releases its bytes';

  r := reserve_upload(u, gen_random_uuid(), 'x', null, 10, 5);
  assert (r ->> 'code') = 'file_too_large', 'per-file cap is enforced';

  r := delete_user_file(u, f1);
  assert (r ->> 'ok')::boolean, 'delete ok';
  assert (get_storage(u) ->> 'used_bytes')::bigint = 0, 'deleting frees the space';
  assert not (delete_user_file(u, f1) ->> 'ok')::boolean, 'double delete is rejected';

  -- drift is repaired by the recalculation
  update storage_usage set used_bytes = 12345 where user_id = u;
  perform recalculate_storage(u);
  assert (select used_bytes from storage_usage where user_id = u) = 0, 'recalculation rebuilds from the registry';

  -- the limit follows the plan, not the code
  update plans set storage_bytes = 1000 where is_free;
  assert user_storage_limit(u) = 1000, 'changing the plan changes the limit';
  r := reserve_upload(u, gen_random_uuid(), 'y', null, 1001);
  assert (r ->> 'code') = 'quota_exceeded', 'new limit enforced';

  raise notice 'PASS storage_quota';
end;
$$;
rollback;
