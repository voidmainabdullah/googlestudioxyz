-- Reserve / commit / release / refund, idempotency, spend order, expiry, no negative balance, paid grants.
begin;
do $$
declare
  u uuid := gen_random_uuid();
  t0 timestamptz := timestamptz '2026-02-01 00:00:00+00';
  r jsonb;
  r2 jsonb;
  res uuid;
  v_bal int;
  v_alloc jsonb;
begin
  update free_credit_settings set enabled = false;     -- keep free credits out of this scenario
  insert into auth.users (id, email, created_at) values (u, 'ledger@example.test', t0);
  insert into ai_action_costs (action_key, label, credits) values ('test_action', 'Test', 3) on conflict (action_key) do update set credits = 3, is_active = true;

  -- grants: one expiring soon, one later, one that never expires
  perform grant_credits(u, 4, 'promo', 'late', 'g-late', t0 + interval '30 days', t0, p_as_of => t0);
  perform grant_credits(u, 4, 'promo', 'soon', 'g-soon', t0 + interval '2 days', t0, p_as_of => t0);
  perform grant_credits(u, 4, 'admin', 'forever', 'g-forever', null, t0, p_as_of => t0);
  r := grant_credits(u, 4, 'admin', 'forever', 'g-forever', null, t0, p_as_of => t0);
  assert (r ->> 'duplicate')::boolean, 'same idempotency key must not grant twice';
  assert (get_wallet(u, t0) ->> 'balance')::int = 12, 'balance is 12';

  -- reserve does not spend, it holds
  r := reserve_credits(u, 'test_action', 'op-1', null, null, null, 15, t0);
  assert (r ->> 'ok')::boolean and (r ->> 'amount')::int = 3, 'reserved 3 from the cost table: ' || r::text;
  res := (r ->> 'reservation_id')::uuid;
  assert (get_wallet(u, t0) ->> 'available')::int = 9 and (get_wallet(u, t0) ->> 'balance')::int = 12, 'reserved credits are held, not spent';
  r2 := reserve_credits(u, 'test_action', 'op-1', null, null, null, 15, t0);
  assert (r2 ->> 'duplicate')::boolean and (r2 ->> 'reservation_id')::uuid = res, 'same key returns the same reservation';

  -- commit consumes the soonest-expiring grant first
  r := commit_credits(u, res, '{"model":"test"}'::jsonb, t0);
  assert (r ->> 'ok')::boolean and (r ->> 'charged')::int = 3, 'charged 3: ' || r::text;
  select allocations into v_alloc from credit_transactions where reservation_id = res;
  assert (select remaining from credit_grants where idempotency_key = 'g-soon') = 1, 'the soonest-expiring grant was spent first';
  assert (select remaining from credit_grants where idempotency_key = 'g-late') = 4 and (select remaining from credit_grants where idempotency_key = 'g-forever') = 4, 'other grants untouched';
  r := commit_credits(u, res, '{}'::jsonb, t0);
  assert (r ->> 'duplicate')::boolean, 'a second commit is a no-op';
  assert (get_wallet(u, t0) ->> 'balance')::int = 9, 'balance 9 after one commit';

  -- release on failure: nothing charged
  r := reserve_credits(u, 'test_action', 'op-2', null, null, null, 15, t0);
  res := (r ->> 'reservation_id')::uuid;
  r := release_credits(u, res, 'failed', '{}'::jsonb, t0);
  assert (r ->> 'ok')::boolean, 'released';
  assert (get_wallet(u, t0) ->> 'balance')::int = 9 and (get_wallet(u, t0) ->> 'reserved')::int = 0, 'a failed operation costs nothing';
  r := commit_credits(u, res, '{}'::jsonb, t0);
  assert not (r ->> 'ok')::boolean, 'a released reservation can no longer be committed';
  assert exists (select 1 from ai_usage_records where reservation_id = res and status = 'failed' and credits_charged = 0), 'failed usage recorded with zero charge';

  -- insufficient credits never goes negative
  r := reserve_credits(u, 'test_action', 'op-big', 1000, null, null, 15, t0);
  assert not (r ->> 'ok')::boolean and (r ->> 'code') = 'insufficient_credits', 'cannot reserve more than is available';
  perform reserve_credits(u, 'test_action', 'op-3', 9, null, null, 15, t0);
  r := reserve_credits(u, 'test_action', 'op-4', 1, null, null, 15, t0);
  assert not (r ->> 'ok')::boolean, 'reserved credits cannot be reserved twice';

  -- stale reservations free themselves after their TTL
  r := reserve_credits(u, 'test_action', 'op-5', 3, null, null, 15, t0 + interval '16 minutes');
  assert (r ->> 'ok')::boolean, 'the stale 9-credit reservation was released after its TTL: ' || r::text;

  -- expiry: the 1 remaining from g-soon expires after 2 days; refund adds a fresh grant
  perform expire_credits(u, t0 + interval '3 days');
  assert (select remaining from credit_grants where idempotency_key = 'g-soon') = 0, 'expired grant is emptied';
  r := refund_credits(u, 3, 'refund for op', 'refund-1', null, t0 + interval '3 days');
  r2 := refund_credits(u, 3, 'refund for op', 'refund-1', null, t0 + interval '3 days');
  assert (r2 ->> 'duplicate')::boolean, 'refunds are idempotent';

  -- paid plan credits: same payment event twice grants once
  r := grant_credits(u, 1000, 'subscription', 'Plus monthly credits', 'sub:whop:pay_123', t0 + interval '31 days', t0, p_as_of => t0);
  r2 := grant_credits(u, 1000, 'subscription', 'Plus monthly credits', 'sub:whop:pay_123', t0 + interval '31 days', t0, p_as_of => t0);
  assert (r ->> 'granted')::boolean and (r2 ->> 'duplicate')::boolean, 'webhook retry must not double-grant';

  -- the ledger is append-only
  begin
    update credit_transactions set amount = 999 where user_id = u;
    assert false, 'ledger update must be blocked';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from credit_transactions where user_id = u;
    assert false, 'ledger delete must be blocked';
  exception when insufficient_privilege then null;
  end;

  -- consistency: wallet balance equals the sum of unexpired grant remainders, and the ledger sums to the balance
  perform expire_credits(u, t0 + interval '3 days');
  select balance into v_bal from credit_wallets where user_id = u;
  assert v_bal = (select coalesce(sum(remaining), 0) from credit_grants where user_id = u), 'wallet equals the sum of grant remainders';
  assert v_bal = (select coalesce(sum(amount), 0) from credit_transactions where user_id = u), 'ledger deltas sum to the balance';

  raise notice 'PASS credits_ledger';
end;
$$;
rollback;
