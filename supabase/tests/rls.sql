-- Row-level security: isolation between users, locked-down writes, owner-only configuration, audit trail.
-- Run as a role that can SET ROLE (the postgres role in the SQL editor can).
begin;
create temp table _ids as select gen_random_uuid() as a, gen_random_uuid() as b, gen_random_uuid() as o;
grant select on _ids to authenticated;
do $$
declare
  a uuid; b uuid; o uuid;
begin
  select _ids.a, _ids.b, _ids.o into a, b, o from _ids;
  update free_credit_settings set enabled = true;
  insert into auth.users (id, email) values (a, 'a@example.test'), (b, 'b@example.test'), (o, 'owner@example.test');
  insert into user_roles (user_id, role) values (o, 'owner');
  perform grant_credits(a, 5, 'admin', 'seed a', 'rls-a');
  perform grant_credits(b, 7, 'admin', 'seed b', 'rls-b');
end;
$$;

-- ---- user A
select set_config('request.jwt.claims', json_build_object('sub', (select a from _ids), 'role', 'authenticated')::text, true);
set local role authenticated;
do $$
declare
  b uuid; n int;
begin
  select _ids.b into b from _ids;
  assert (select count(*) from credit_wallets) = 1, 'A sees only their own wallet';
  assert (select count(*) from credit_wallets where user_id = b) = 0, 'A cannot see B''s wallet';
  assert (select count(*) from credit_transactions where user_id = b) = 0, 'A cannot see B''s ledger';
  assert (select count(*) from profiles) = 1, 'A sees only their own profile';
  assert (select count(*) from user_roles) = 0, 'a normal user sees no role rows (only their own)';
  assert not public.is_owner(), 'A is not an owner';

  begin insert into user_roles (user_id, role) values ((select a from _ids), 'owner'); assert false, 'role escalation must fail';
  exception when insufficient_privilege then null; end;
  begin update credit_wallets set balance = 1000000; assert false, 'wallet write must fail';
  exception when insufficient_privilege then null; end;
  begin perform grant_credits((select a from _ids), 1000, 'admin', 'mint', 'mint-1'); assert false, 'a user cannot call grant_credits';
  exception when insufficient_privilege then null; end;
  begin update profiles set email = 'spoof@example.test'; assert false, 'email column is not user-editable';
  exception when insufficient_privilege then null; end;
  update profiles set full_name = 'Alice';
  assert (select full_name from profiles) = 'Alice', 'display name is editable';

  update plans set display_name = 'Hacked' where slug = 'plus';
  get diagnostics n = row_count;
  assert n = 0, 'a normal user cannot edit plans (RLS filters the row)';
  begin insert into plans (slug, display_name) values ('evil', 'Evil'); assert false, 'plan insert must fail';
  exception when insufficient_privilege then null; end;
  assert (select count(*) from owner_audit_logs) = 0, 'a normal user cannot read the audit log';
  assert (select count(*) from payment_webhook_events) = 0, 'a normal user cannot read webhook events';
end;
$$;
reset role;

-- ---- owner
select set_config('request.jwt.claims', json_build_object('sub', (select o from _ids), 'role', 'authenticated')::text, true);
set local role authenticated;
do $$
declare
  n int;
begin
  assert public.is_owner(), 'owner is recognised';
  update plans set description = 'Edited by the owner' where slug = 'plus';
  get diagnostics n = row_count;
  assert n = 1, 'the owner can edit plans';
  assert exists (select 1 from owner_audit_logs where entity = 'plans' and action = 'update' and actor_id = (select o from _ids) and new_value ->> 'description' = 'Edited by the owner' and previous_value ->> 'description' <> 'Edited by the owner'), 'the change was audited with the actor and both values';
  begin update plans set monthly_credits = 150 where slug = 'plus'; assert false, 'credits must be a multiple of 100';
  exception when check_violation then null; end;
  begin update plans set monthly_credits = 10100 where slug = 'plus'; assert false, 'credits must be at most 10000';
  exception when check_violation then null; end;
  update plans set monthly_credits = 10000 where slug = 'plus';
  update plans set monthly_credits = 100 where slug = 'plus';
  begin update owner_audit_logs set action = 'custom'; assert false, 'audit log is append-only';
  exception when insufficient_privilege then null; end;
  assert (select count(*) from credit_wallets) >= 3, 'the owner can read wallets for support';
end;
$$;
reset role;
do $$ begin raise notice 'PASS rls'; end $$;
rollback;
