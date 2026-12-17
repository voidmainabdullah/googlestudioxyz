-- 0700: approval grants, single-use bootstrap tokens and durable LangGraph checkpoints for machine-executed Genius runs.
-- Additive. On a database that already ran 0650 the first table statement is a no-op and only the new columns are added.
-- All functions are service-role only; browser roles have no access to any of these tables.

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

ALTER TABLE public.execution_runs
  ADD COLUMN IF NOT EXISTS user_id uuid,
  ADD COLUMN IF NOT EXISTS plan_hash text,
  ADD COLUMN IF NOT EXISTS plan jsonb,
  ADD COLUMN IF NOT EXISTS approval_state text NOT NULL DEFAULT 'approved' CHECK (approval_state IN ('approved', 'revoked')),
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS grant_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS action_status jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS current_step text,
  ADD COLUMN IF NOT EXISTS started_at timestamptz,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS recovery jsonb,
  ADD COLUMN IF NOT EXISTS verification jsonb;

-- Replay protection: a bootstrap token id can be recorded exactly once.
CREATE TABLE IF NOT EXISTS public.execution_tokens (
  jti text PRIMARY KEY,
  run_id text NOT NULL REFERENCES public.execution_runs (execution_id) ON DELETE CASCADE,
  used_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.execution_tokens ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.execution_audit (
  id bigserial PRIMARY KEY,
  run_id text NOT NULL,
  workspace_id text NOT NULL,
  actor text NOT NULL,
  event text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.execution_audit ENABLE ROW LEVEL SECURITY;

-- LangGraph checkpoints. Tenant-scoped by workspace_id; the blobs hold graph state only, never credentials.
CREATE TABLE IF NOT EXISTS public.genius_checkpoints (
  thread_id text NOT NULL,
  checkpoint_ns text NOT NULL DEFAULT '',
  checkpoint_id text NOT NULL,
  parent_id text,
  workspace_id text NOT NULL,
  checkpoint text NOT NULL,
  metadata text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
);
ALTER TABLE public.genius_checkpoints ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.genius_checkpoint_writes (
  thread_id text NOT NULL,
  checkpoint_ns text NOT NULL DEFAULT '',
  checkpoint_id text NOT NULL,
  task_id text NOT NULL,
  idx integer NOT NULL,
  channel text NOT NULL,
  value text NOT NULL,
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
);
ALTER TABLE public.genius_checkpoint_writes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.execution_runs, public.execution_tokens, public.execution_audit, public.genius_checkpoints, public.genius_checkpoint_writes FROM anon, authenticated;

-- ---- run lifecycle (service role only) --------------------------------------------------------------------------------------
-- Creates a run once per (workspace, idempotency key); a repeat returns the existing run unchanged (never a changed plan).
CREATE OR REPLACE FUNCTION public.zedue_run_create(p_run jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE r public.execution_runs;
BEGIN
  -- a finished run frees its idempotency key (re-approving the same plan later is a new run); a running one is returned as is
  UPDATE public.execution_runs SET idempotency_key = idempotency_key || '#' || execution_id
   WHERE workspace_id = p_run->>'workspace_id' AND idempotency_key = p_run->>'idempotency_key' AND state <> 'running';
  INSERT INTO public.execution_runs (execution_id, workspace_id, idempotency_key, provider, provider_execution_id, workflow_type, workflow_version,
    user_id, plan_hash, plan, approval_state, approved_at, grant_expires_at, started_at, lifecycle, state)
  VALUES (p_run->>'execution_id', p_run->>'workspace_id', p_run->>'idempotency_key', p_run->>'provider', coalesce(p_run->>'provider_execution_id', 'pending'),
    coalesce(p_run->>'workflow_type', 'genius.execute'), coalesce((p_run->>'workflow_version')::int, 1), (p_run->>'user_id')::uuid, p_run->>'plan_hash',
    p_run->'plan', 'approved', now(), (p_run->>'grant_expires_at')::timestamptz, now(), 'applying', 'running')
  ON CONFLICT (workspace_id, idempotency_key) DO NOTHING;
  SELECT * INTO r FROM public.execution_runs WHERE workspace_id = p_run->>'workspace_id' AND idempotency_key = p_run->>'idempotency_key';
  INSERT INTO public.execution_audit (run_id, workspace_id, actor, event, detail) VALUES (r.execution_id, r.workspace_id, coalesce(p_run->>'user_id', 'system'), 'run.approved', jsonb_build_object('plan_hash', r.plan_hash, 'provider', r.provider));
  RETURN to_jsonb(r);
END $$;

CREATE OR REPLACE FUNCTION public.zedue_run_get(p_run_id text) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$ SELECT to_jsonb(r) FROM public.execution_runs r WHERE r.execution_id = p_run_id $$;

CREATE OR REPLACE FUNCTION public.zedue_run_set_provider(p_run_id text, p_provider_execution_id text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$ WITH u AS (UPDATE public.execution_runs SET provider_execution_id = p_provider_execution_id, updated_at = now() WHERE execution_id = p_run_id AND provider_execution_id = 'pending' RETURNING 1) SELECT EXISTS (SELECT 1 FROM u) $$;

-- Atomic single use: the first caller records the token id and marks the run claimed; every later caller gets false.
CREATE OR REPLACE FUNCTION public.zedue_run_claim(p_jti text, p_run_id text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE n int;
BEGIN
  INSERT INTO public.execution_tokens (jti, run_id) VALUES (p_jti, p_run_id) ON CONFLICT (jti) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 1 THEN
    UPDATE public.execution_runs SET claimed_at = coalesce(claimed_at, now()), updated_at = now() WHERE execution_id = p_run_id;
    INSERT INTO public.execution_audit (run_id, workspace_id, actor, event) SELECT execution_id, workspace_id, 'runtime', 'run.claimed' FROM public.execution_runs WHERE execution_id = p_run_id;
  END IF;
  RETURN n = 1;
END $$;

CREATE OR REPLACE FUNCTION public.zedue_run_action(p_run_id text, p_action_id text, p_status jsonb) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$ UPDATE public.execution_runs SET action_status = action_status || jsonb_build_object(p_action_id, p_status), current_step = p_action_id, attempts = attempts + 1, updated_at = now()
      WHERE execution_id = p_run_id AND state = 'running' RETURNING action_status $$;

CREATE OR REPLACE FUNCTION public.zedue_run_finish(p_run_id text, p_state text, p_lifecycle text, p_verification jsonb, p_error text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE r public.execution_runs;
BEGIN
  UPDATE public.execution_runs SET state = p_state, lifecycle = p_lifecycle, verification = p_verification, error = p_error, completed_at = now(), updated_at = now(), current_step = NULL
   WHERE execution_id = p_run_id AND state = 'running' RETURNING * INTO r;
  IF r.execution_id IS NULL THEN SELECT * INTO r FROM public.execution_runs WHERE execution_id = p_run_id; END IF;
  INSERT INTO public.execution_audit (run_id, workspace_id, actor, event, detail) VALUES (r.execution_id, r.workspace_id, 'runtime', 'run.' || r.state, jsonb_build_object('lifecycle', r.lifecycle));
  RETURN to_jsonb(r);
END $$;

-- Revoking approval stops further actions; the run is cancelled.
CREATE OR REPLACE FUNCTION public.zedue_run_cancel(p_run_id text) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$ UPDATE public.execution_runs SET approval_state = 'revoked', state = 'cancelled', lifecycle = 'cancelled', completed_at = now(), updated_at = now() WHERE execution_id = p_run_id AND state = 'running' RETURNING to_jsonb(execution_runs.*) $$;

-- ---- checkpoint storage ---------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.zedue_ckpt_put(p_thread text, p_ns text, p_id text, p_parent text, p_ws text, p_checkpoint text, p_metadata text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$ INSERT INTO public.genius_checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_id, workspace_id, checkpoint, metadata) VALUES (p_thread, p_ns, p_id, p_parent, p_ws, p_checkpoint, p_metadata)
      ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id) DO UPDATE SET checkpoint = excluded.checkpoint, metadata = excluded.metadata RETURNING true $$;
CREATE OR REPLACE FUNCTION public.zedue_ckpt_get(p_thread text, p_ns text, p_id text DEFAULT NULL) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$ SELECT jsonb_build_object('checkpoint_id', c.checkpoint_id, 'parent_id', c.parent_id, 'checkpoint', c.checkpoint, 'metadata', c.metadata,
        'writes', coalesce((SELECT jsonb_agg(jsonb_build_object('task_id', w.task_id, 'idx', w.idx, 'channel', w.channel, 'value', w.value) ORDER BY w.task_id, w.idx)
                  FROM public.genius_checkpoint_writes w WHERE w.thread_id = c.thread_id AND w.checkpoint_ns = c.checkpoint_ns AND w.checkpoint_id = c.checkpoint_id), '[]'::jsonb))
      FROM public.genius_checkpoints c WHERE c.thread_id = p_thread AND c.checkpoint_ns = p_ns AND (p_id IS NULL OR c.checkpoint_id = p_id)
      ORDER BY c.checkpoint_id DESC LIMIT 1 $$;
CREATE OR REPLACE FUNCTION public.zedue_ckpt_put_writes(p_thread text, p_ns text, p_id text, p_task text, p_writes jsonb) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $$ INSERT INTO public.genius_checkpoint_writes (thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, value)
      SELECT p_thread, p_ns, p_id, p_task, (w->>'idx')::int, w->>'channel', w->>'value' FROM jsonb_array_elements(p_writes) w
      ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id, task_id, idx) DO UPDATE SET value = excluded.value RETURNING true $$;
CREATE OR REPLACE FUNCTION public.zedue_ckpt_delete_thread(p_thread text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  DELETE FROM public.genius_checkpoint_writes WHERE thread_id = p_thread;
  DELETE FROM public.genius_checkpoints WHERE thread_id = p_thread;
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.zedue_run_create(jsonb), public.zedue_run_get(text), public.zedue_run_set_provider(text, text), public.zedue_run_claim(text, text),
  public.zedue_run_action(text, text, jsonb), public.zedue_run_finish(text, text, text, jsonb, text), public.zedue_run_cancel(text),
  public.zedue_ckpt_put(text, text, text, text, text, text, text), public.zedue_ckpt_get(text, text, text), public.zedue_ckpt_put_writes(text, text, text, text, jsonb),
  public.zedue_ckpt_delete_thread(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.zedue_run_create(jsonb), public.zedue_run_get(text), public.zedue_run_set_provider(text, text), public.zedue_run_claim(text, text),
  public.zedue_run_action(text, text, jsonb), public.zedue_run_finish(text, text, text, jsonb, text), public.zedue_run_cancel(text),
  public.zedue_ckpt_put(text, text, text, text, text, text, text), public.zedue_ckpt_get(text, text, text), public.zedue_ckpt_put_writes(text, text, text, text, jsonb),
  public.zedue_ckpt_delete_thread(text) TO service_role;
