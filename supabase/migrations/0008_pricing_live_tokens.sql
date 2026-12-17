-- GeniCRM 0008: seeded pricing rows use live {tokens} instead of typed numbers.
-- Idempotent and non-destructive: only rows whose text is EXACTLY one of the original seed strings are rewritten; anything the
-- owner typed themselves is left alone. With tokens, "{credits} credits every month" always shows the plan's saved monthly credits.
-- Tokens: {credits} {storage} {free_credits} {free_every} {free_days} and any plan limit key such as {daily_ai_operations}.
-- Requires 0005 and 0007.

create or replace function public._tokenise_pricing_rows(p_rows jsonb)
returns jsonb
language sql
immutable
as $$
  select coalesce(
    jsonb_agg(
      case e ->> 'label'
        when '1,000 credits every month' then jsonb_set(e, '{label}', to_jsonb('{credits} credits every month'::text))
        when '3,000 credits every month' then jsonb_set(e, '{label}', to_jsonb('{credits} credits every month'::text))
        when '1 GB private file storage' then jsonb_set(e, '{label}', to_jsonb('{storage} private file storage'::text))
        when '10 GB private file storage' then jsonb_set(e, '{label}', to_jsonb('{storage} private file storage'::text))
        when '100 GB private file storage' then jsonb_set(e, '{label}', to_jsonb('{storage} private file storage'::text))
        when '5 free credits a day for your first 3 days' then jsonb_set(e, '{label}', to_jsonb('{free_credits} free credits every {free_every} for your first {free_days} days'::text))
        else e
      end
      order by ord
    ),
    '[]'::jsonb
  )
  from jsonb_array_elements(case when jsonb_typeof(p_rows) = 'array' then p_rows else '[]'::jsonb end) with ordinality as t (e, ord);
$$;

update public.plan_display
   set features = public._tokenise_pricing_rows(features)
 where features::text <> public._tokenise_pricing_rows(features)::text;

-- the frozen published copy too, so the live page picks the tokens up without a re-publish
update public.pricing_page_config
   set published_snapshot = jsonb_set(
         published_snapshot,
         '{cards}',
         (
           select coalesce(jsonb_agg(jsonb_set(c, '{features}', public._tokenise_pricing_rows(c -> 'features')) order by ord), '[]'::jsonb)
           from jsonb_array_elements(published_snapshot -> 'cards') with ordinality as t (c, ord)
         )
       )
 where published_snapshot is not null and jsonb_typeof(published_snapshot -> 'cards') = 'array';

drop function if exists public._tokenise_pricing_rows(jsonb);
