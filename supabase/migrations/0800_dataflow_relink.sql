-- Re-linking support for the data flow engine.
-- A record update event now also carries the PREVIOUS values of the fields that changed ("before"), so when a record is
-- connected to a different target record the engine can recompute the target it moved away from as well as the new one.
-- Only the changed fields are included (not the whole record). Everything else about the claim is unchanged from 0750.
create or replace function public.crm_outbox_claim(p_worker text, p_limit integer default 50, p_lease_seconds integer default 120)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  out jsonb;
begin
  with due as (
    select o.event_id from public.genius_outbox o
    where o.status = 'pending' and o.workspace_id is not null and o.next_attempt_at <= now() and (o.locked_until is null or o.locked_until < now())
    order by o.created_at limit least(greatest(p_limit, 1), 500) for update skip locked
  ), claimed as (
    update public.genius_outbox o set locked_until = now() + make_interval(secs => p_lease_seconds), locked_by = left(p_worker, 80), attempts = o.attempts + 1
    from due where o.event_id = due.event_id returning o.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('eventId', e.event_id, 'workspaceId', e.workspace_id, 'type', e.type, 'moduleId', e.module_id, 'entityId', e.record_id,
    'version', e.record_version, 'actorId', e.actor_user_id, 'changedFields', to_jsonb(e.changed_fields), 'after', e.after_value, 'occurredAt', e.occurred_at, 'attempts', c.attempts,
    'correlationId', e.correlation_id,
    'before', case when e.type = 'record.updated' and jsonb_typeof(e.before_value) = 'object'
      then (select coalesce(jsonb_object_agg(k, coalesce(e.before_value -> k, 'null'::jsonb)), '{}'::jsonb) from unnest(e.changed_fields) k) end) order by e.occurred_at), '[]'::jsonb)
  into out from claimed c join public.genius_domain_events e on e.event_id = c.event_id;
  return out;
end;
$$;

do $$
begin
  execute 'revoke all on function public.crm_outbox_claim(text, integer, integer) from public, anon, authenticated';
  execute 'grant execute on function public.crm_outbox_claim(text, integer, integer) to service_role';
end $$;
