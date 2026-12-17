-- Free Forever schedule: 5 credits at signup, +24h, +48h; nothing after 72h. Uses p_as_of (service role / owner / SQL session only).
begin;
do $$
declare
  u uuid := gen_random_uuid();
  t0 timestamptz := timestamptz '2026-01-01 12:00:00+00';
  r jsonb;
  w jsonb;
begin
  insert into free_credit_settings (id) values (true) on conflict (id) do nothing;
  -- users are inserted with the settings off so the sign-up trigger issues nothing against the real clock;
  -- the schedule is then driven only through p_as_of and is fully deterministic
  update free_credit_settings set enabled = false, recurring_enabled = true, credits_per_grant = 5, interval_hours = 24, duration_days = 3, expire_unused = false;
  insert into auth.users (id, email, created_at) values (u, 'schedule@example.test', t0);
  update free_credit_settings set enabled = true;

  r := claim_free_credits(u, t0);
  assert (r ->> 'credits')::int = 5, 'signup grant should be 5, got ' || r::text;
  r := claim_free_credits(u, t0 + interval '23 hours 59 minutes');
  assert (r ->> 'credits')::int = 0, 'nothing is due before +24h';
  r := claim_free_credits(u, t0 + interval '24 hours');
  assert (r ->> 'credits')::int = 5, '+24h grant should be 5';
  r := claim_free_credits(u, t0 + interval '24 hours');
  assert (r ->> 'credits')::int = 0, 'claiming twice must not duplicate';
  r := claim_free_credits(u, t0 + interval '48 hours');
  assert (r ->> 'credits')::int = 5, '+48h grant should be 5';
  r := claim_free_credits(u, t0 + interval '72 hours');
  assert (r ->> 'credits')::int = 0, 'no grant at +72h';
  r := claim_free_credits(u, t0 + interval '30 days');
  assert (r ->> 'credits')::int = 0, 'no grant after the free window';
  w := get_wallet(u, t0 + interval '30 days');
  assert (w ->> 'balance')::int = 15, 'total free credits must be 15, got ' || w::text;

  -- a user who comes back after the whole window gets every missed grant once, never more
  u := gen_random_uuid();
  update free_credit_settings set enabled = false;
  insert into auth.users (id, email, created_at) values (u, 'latecomer@example.test', t0);
  update free_credit_settings set enabled = true;
  r := claim_free_credits(u, t0 + interval '10 days');
  assert (r ->> 'credits')::int = 15, 'a late first claim catches up to 15, got ' || r::text;
  r := claim_free_credits(u, t0 + interval '10 days');
  assert (r ->> 'credits')::int = 0, 'catch-up must not repeat';

  -- settings are editable: disable recurring grants -> only the signup grant
  update free_credit_settings set enabled = false;
  u := gen_random_uuid();
  insert into auth.users (id, email, created_at) values (u, 'single@example.test', t0);
  update free_credit_settings set enabled = true, recurring_enabled = false;
  r := claim_free_credits(u, t0 + interval '5 days');
  assert (r ->> 'credits')::int = 5, 'with recurring off only the signup grant is issued, got ' || r::text;

  -- unused credits can expire
  update free_credit_settings set enabled = false;
  u := gen_random_uuid();
  insert into auth.users (id, email, created_at) values (u, 'expiring@example.test', t0);
  update free_credit_settings set enabled = true, recurring_enabled = true, expire_unused = true, expiry_hours = 24;
  r := claim_free_credits(u, t0);
  assert (get_wallet(u, t0) ->> 'balance')::int = 5, 'granted';
  perform expire_credits(u, t0 + interval '25 hours');
  assert (get_wallet(u, t0 + interval '25 hours') ->> 'balance')::int = 0, 'expired after 24h';

  -- master switch
  update free_credit_settings set enabled = false;
  u := gen_random_uuid();
  insert into auth.users (id, email, created_at) values (u, 'off@example.test', t0);
  r := claim_free_credits(u, t0 + interval '5 days');
  assert (r ->> 'credits')::int = 0, 'disabled settings issue nothing';

  raise notice 'PASS credits_schedule';
end;
$$;
rollback;
