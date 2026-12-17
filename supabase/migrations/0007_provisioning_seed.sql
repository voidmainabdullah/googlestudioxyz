-- GeniCRM 0007: new-user provisioning (wallet, storage row, free credits) and seed data (plans, features, limits,
-- AI action costs, default pricing page content). Idempotent: every insert is "on conflict do nothing", so re-running it
-- never overwrites anything an owner has edited. Requires 0006.

-- ---------------------------------------------------------------- provisioning
create or replace function public.provision_user(p_user uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.credit_wallets (user_id) values (p_user) on conflict (user_id) do nothing;
  insert into public.storage_usage (user_id) values (p_user) on conflict (user_id) do nothing;
  perform public.claim_free_credits(p_user);
end;
$$;
revoke all on function public.provision_user(uuid) from public, anon, authenticated;
grant execute on function public.provision_user(uuid) to service_role;

-- The sign-up trigger: profile first (always), then provisioning. A provisioning problem must never block a sign-up, so
-- it is caught and logged; the server provisions lazily on the user's first request as a safety net.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (id, email, full_name, avatar_url)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'),
    coalesce(new.raw_user_meta_data ->> 'avatar_url', new.raw_user_meta_data ->> 'picture')
  )
  on conflict (id) do nothing;

  begin
    perform public.provision_user(new.id);
  exception when others then
    raise warning 'provision_user failed for %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

-- ---------------------------------------------------------------- feature registry
insert into public.feature_registry (key, label, description, category, supports_limit, sort_order) values
  ('studio_ai', 'Genius Studio AI', 'Describe a CRM and let the Studio build or change it. Limited = operations per day.', 'ai', true, 10),
  ('geni', 'Geni assistant', 'The floating AI tasker that performs actions for you. Limited = tasks per day.', 'ai', true, 20),
  ('cloud_storage', 'Cloud file storage', 'Upload files to your private cloud storage (the size cap is the plan''s storage limit).', 'storage', false, 30)
on conflict (key) do nothing;

-- ---------------------------------------------------------------- plans
insert into public.plans (slug, display_name, description, is_free, is_enterprise, subscribable, monthly_price_cents, annual_price_cents, monthly_credits, storage_bytes, enterprise_info, sort_order) values
  ('free', 'Free Forever', 'Everything you need to try GeniCRM.', true, false, false, 0, 0, 0, 1073741824, '', 10),
  ('plus', 'Plus', 'For individuals and small teams that build every day.', false, false, true, 700, 5988, 1000, 10737418240, '', 20),
  ('business', 'Business', 'For growing teams that rely on GeniCRM.', false, false, true, 1500, 9588, 3000, 107374182400, '', 30),
  ('enterprise', 'Enterprise', 'Custom pricing and entitlements for larger organisations.', false, true, false, null, null, 0, 1099511627776, 'Custom credits, storage, security review and onboarding. Contact us to design a plan.', 40)
on conflict (slug) do nothing;

-- feature matrix: free = included, premium = included as a paid-tier feature, limited = capped per day, disabled = off
insert into public.plan_features (plan_id, feature_key, mode, limit_value)
select p.id, v.feature_key, v.mode, v.limit_value
from (values
  ('free', 'studio_ai', 'limited', 10), ('plus', 'studio_ai', 'free', null), ('business', 'studio_ai', 'free', null), ('enterprise', 'studio_ai', 'free', null),
  ('free', 'geni', 'limited', 5), ('plus', 'geni', 'premium', null), ('business', 'geni', 'premium', null), ('enterprise', 'geni', 'premium', null),
  ('free', 'cloud_storage', 'free', null), ('plus', 'cloud_storage', 'free', null), ('business', 'cloud_storage', 'free', null), ('enterprise', 'cloud_storage', 'free', null)
) as v(plan_slug, feature_key, mode, limit_value)
join public.plans p on p.slug = v.plan_slug
on conflict (plan_id, feature_key) do nothing;

-- per-plan limits (null = unlimited)
insert into public.plan_limits (plan_id, limit_key, value)
select p.id, v.limit_key, v.value
from (values
  ('free', 'daily_ai_operations', 20), ('plus', 'daily_ai_operations', 300), ('business', 'daily_ai_operations', 1500), ('enterprise', 'daily_ai_operations', null),
  ('free', 'workspaces', 3), ('plus', 'workspaces', 25), ('business', 'workspaces', 100), ('enterprise', 'workspaces', null),
  ('free', 'files', 100), ('plus', 'files', 5000), ('business', 'files', 50000), ('enterprise', 'files', null),
  ('free', 'max_file_bytes', 26214400), ('plus', 'max_file_bytes', 52428800), ('business', 'max_file_bytes', 104857600), ('enterprise', 'max_file_bytes', 104857600)
) as v(plan_slug, limit_key, value)
join public.plans p on p.slug = v.plan_slug
on conflict (plan_id, limit_key) do nothing;

-- ---------------------------------------------------------------- AI action costs (the only place costs live)
insert into public.ai_action_costs (action_key, label, description, feature_key, credits) values
  ('generation', 'AI generation', 'Studio designs a new CRM, module or dashboard.', 'studio_ai', 3),
  ('editing', 'AI editing', 'Studio changes something that already exists.', 'studio_ai', 1),
  ('data_processing', 'AI data processing', 'AI reads, summarises or transforms your records.', 'studio_ai', 1),
  ('geni_task', 'Geni task', 'One task performed by Geni.', 'geni', 1)
on conflict (action_key) do nothing;

-- ---------------------------------------------------------------- pricing page defaults
insert into public.plan_display (plan_id, subtitle, description, billing_note, badge_text, cta_text, visible, highlighted, custom_info, features)
select p.id, v.subtitle, v.description, v.billing_note, v.badge_text, v.cta_text, true, v.highlighted, v.custom_info, v.features::jsonb
from (values
  ('free', 'Try it, no card needed', 'Get started with free credits and private storage.', '', '', 'Start free', false, '',
   '[{"icon":"Sparkles","label":"5 free credits a day for your first 3 days","highlight":false},{"icon":"HardDrive","label":"1 GB private file storage","highlight":false},{"icon":"Wand2","label":"Genius Studio AI (daily limit)","highlight":false},{"icon":"Bot","label":"Geni assistant (daily limit)","highlight":false}]'),
  ('plus', 'For people who build every day', 'More credits, more storage, and the full Geni assistant.', '', 'Most popular', 'Choose Plus', true, '',
   '[{"icon":"Sparkles","label":"1,000 credits every month","highlight":true},{"icon":"HardDrive","label":"10 GB private file storage","highlight":false},{"icon":"Wand2","label":"Genius Studio AI","highlight":false},{"icon":"Bot","label":"Geni assistant","highlight":false},{"icon":"Zap","label":"Higher daily usage limits","highlight":false}]'),
  ('business', 'For teams that rely on it', 'Room to grow with generous credits and storage.', '', '', 'Choose Business', false, '',
   '[{"icon":"Sparkles","label":"3,000 credits every month","highlight":true},{"icon":"HardDrive","label":"100 GB private file storage","highlight":false},{"icon":"Wand2","label":"Genius Studio AI","highlight":false},{"icon":"Bot","label":"Geni assistant","highlight":false},{"icon":"Zap","label":"Highest standard usage limits","highlight":false}]'),
  ('enterprise', 'Built around your organisation', 'Custom credits, storage and entitlements.', '', '', 'Contact us', false, 'Tell us what you need and we will design a plan together.',
   '[{"icon":"Sparkles","label":"Custom credit allocation","highlight":false},{"icon":"HardDrive","label":"Custom storage","highlight":false},{"icon":"Shield","label":"Custom entitlements and review","highlight":false},{"icon":"Headphones","label":"Dedicated onboarding","highlight":false}]')
) as v(plan_slug, subtitle, description, billing_note, badge_text, cta_text, highlighted, custom_info, features)
join public.plans p on p.slug = v.plan_slug
on conflict (plan_id) do nothing;

update public.pricing_page_config
   set recommended_plan_id = (select id from public.plans where slug = 'plus')
 where id and recommended_plan_id is null;

-- ---------------------------------------------------------------- backfill: accounts that existed before this migration
do $$
declare
  u record;
begin
  for u in select id from auth.users loop
    begin
      perform public.provision_user(u.id);
    exception when others then
      raise warning 'provision_user failed for %: %', u.id, sqlerrm;
    end;
  end loop;
end;
$$;
