-- 0650: Supabase Queues (PGMQ) for durable dispatch, plus the execution_runs ledger for workflow runtimes.
-- Additive and safe to re-run. Requires the pgmq extension (Dashboard > Integrations > Queues enables it).
-- Queue access is server-only: browser roles get no privileges on pgmq or on the wrapper functions.

CREATE EXTENSION IF NOT EXISTS pgmq;

SELECT pgmq.create('zedue_events')
WHERE NOT EXISTS (SELECT 1 FROM pgmq.list_queues() WHERE queue_name = 'zedue_events');
SELECT pgmq.create('zedue_events_dlq')
WHERE NOT EXISTS (SELECT 1 FROM pgmq.list_queues() WHERE queue_name = 'zedue_events_dlq');

-- Wrapper functions: the only queue surface the server calls (via the service role).
CREATE OR REPLACE FUNCTION public.zedue_enqueue(p_message jsonb, p_delay integer DEFAULT 0)
RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pgmq', 'pg_temp'
AS $$ SELECT msg_id FROM pgmq.send('zedue_events', p_message, p_delay) AS msg_id $$;

CREATE OR REPLACE FUNCTION public.zedue_dequeue(p_vt integer DEFAULT 30, p_qty integer DEFAULT 10)
RETURNS TABLE (msg_id bigint, read_ct integer, enqueued_at timestamptz, vt timestamptz, message jsonb)
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pgmq', 'pg_temp'
AS $$ SELECT r.msg_id, r.read_ct, r.enqueued_at, r.vt, r.message FROM pgmq.read('zedue_events', p_vt, p_qty) r $$;

-- Successful processing: archive (keeps history for replay and audit).
CREATE OR REPLACE FUNCTION public.zedue_ack(p_msg_id bigint)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pgmq', 'pg_temp'
AS $$ SELECT pgmq.archive('zedue_events', p_msg_id) $$;

-- Poison messages: move to the dead-letter queue after max attempts.
CREATE OR REPLACE FUNCTION public.zedue_dead_letter(p_msg_id bigint, p_message jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pgmq', 'pg_temp'
AS $$ BEGIN PERFORM pgmq.send('zedue_events_dlq', p_message); RETURN pgmq.archive('zedue_events', p_msg_id); END $$;

CREATE OR REPLACE FUNCTION public.zedue_queue_depth()
RETURNS TABLE (queue_name text, queue_length bigint, oldest_msg_age_sec integer)
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pgmq', 'pg_temp'
AS $$ SELECT m.queue_name, m.queue_length, m.oldest_msg_age_sec FROM pgmq.metrics_all() m WHERE m.queue_name LIKE 'zedue_events%' $$;

REVOKE ALL ON FUNCTION public.zedue_enqueue(jsonb, integer), public.zedue_dequeue(integer, integer), public.zedue_ack(bigint),
  public.zedue_dead_letter(bigint, jsonb), public.zedue_queue_depth() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.zedue_enqueue(jsonb, integer), public.zedue_dequeue(integer, integer), public.zedue_ack(bigint),
  public.zedue_dead_letter(bigint, jsonb), public.zedue_queue_depth() TO service_role;

-- Transactional outbox: a verified webhook row and its queue message commit together or not at all.
CREATE OR REPLACE FUNCTION public.zedue_outbox_enqueue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pgmq', 'pg_temp'
AS $$
BEGIN
  PERFORM pgmq.send('zedue_events', jsonb_build_object(
    'kind', TG_ARGV[0], 'event_id', NEW.event_id, 'provider', NEW.provider, 'row_id', NEW.id, 'dedupe', TG_ARGV[0] || ':' || NEW.provider || ':' || NEW.event_id));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.zedue_outbox_enqueue() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS payment_webhook_events_outbox ON public.payment_webhook_events;
CREATE TRIGGER payment_webhook_events_outbox AFTER INSERT ON public.payment_webhook_events
  FOR EACH ROW EXECUTE FUNCTION public.zedue_outbox_enqueue('billing.event');

-- One row per workflow run: one runtime, one provider execution id, never re-selected.
CREATE TABLE IF NOT EXISTS public.execution_runs (
  execution_id text PRIMARY KEY,
  workspace_id text NOT NULL,
  idempotency_key text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('inline', 'cloudflare_workflows', 'temporal')),
  provider_execution_id text NOT NULL,
  workflow_type text NOT NULL,
  workflow_version integer NOT NULL DEFAULT 1,
  state text NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'completed', 'failed', 'cancelled')),
  lifecycle text NOT NULL DEFAULT 'planned',
  attempts integer NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, idempotency_key)
);
ALTER TABLE public.execution_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.execution_runs FROM anon, authenticated;
-- No policies: only the service role (server) reads or writes execution runs.
