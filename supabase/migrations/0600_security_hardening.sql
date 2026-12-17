-- 0600: Harden application-role database privileges and workspace helper RPCs.
-- Safe to apply after 0550_crm_migration.sql.
-- This migration deliberately preserves normal authenticated CRUD grants on
-- user_ui_preferences and the actor-scoped INSERT grant on crm_audit_events.

BEGIN;

-- Browser-facing roles never need table-level TRUNCATE, TRIGGER or REFERENCES.
-- RLS does not protect TRUNCATE, and these privileges are not required for
-- ordinary PostgREST CRUD. Keep service_role and database-owner privileges.
REVOKE TRUNCATE, TRIGGER, REFERENCES
  ON ALL TABLES IN SCHEMA public
  FROM PUBLIC, anon, authenticated;

-- Apply the same least-privilege rule to future tables created by postgres
-- through Supabase migrations.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLES
  FROM PUBLIC, anon, authenticated;

-- Prevent authenticated/anonymous callers from asking whether another user
-- belongs to a workspace or has a permission. Service-role server code may
-- still perform an explicit user-scoped check using a server-only credential.
CREATE OR REPLACE FUNCTION public.crm_has_permission(
  p_workspace text,
  p_permission text,
  p_user uuid DEFAULT auth.uid()
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  m record;
  o boolean;
BEGIN
  IF p_user IS NULL OR p_workspace IS NULL OR p_permission IS NULL THEN
    RETURN FALSE;
  END IF;

  IF COALESCE(auth.role(), '') <> 'service_role'
     AND p_user IS DISTINCT FROM auth.uid() THEN
    RETURN FALSE;
  END IF;

  SELECT wm.role, wm.permissions
    INTO m
    FROM public.workspace_members wm
    JOIN public.workspaces w ON w.id = wm.workspace_id
   WHERE wm.workspace_id = p_workspace
     AND wm.user_id = p_user
     AND wm.status = 'active'
     AND w.deleted_at IS NULL;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.workspace_permissions
     WHERE key = p_permission
  ) THEN
    RETURN FALSE;
  END IF;

  IF m.role = 'owner' THEN
    RETURN TRUE;
  END IF;

  IF COALESCE(m.permissions -> 'deny', '[]'::jsonb) ? p_permission THEN
    RETURN FALSE;
  END IF;

  IF COALESCE(m.permissions -> 'grant', '[]'::jsonb) ? p_permission THEN
    RETURN TRUE;
  END IF;

  SELECT allowed
    INTO o
    FROM public.workspace_role_overrides
   WHERE workspace_id = p_workspace
     AND role = m.role
     AND permission = p_permission;

  IF FOUND THEN
    RETURN COALESCE(o, FALSE);
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.workspace_role_permissions
     WHERE role = m.role
       AND permission = p_permission
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.crm_is_member(
  p_workspace text,
  p_user uuid DEFAULT auth.uid()
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_user IS NULL OR p_workspace IS NULL THEN
    RETURN FALSE;
  END IF;

  IF COALESCE(auth.role(), '') <> 'service_role'
     AND p_user IS DISTINCT FROM auth.uid() THEN
    RETURN FALSE;
  END IF;

  RETURN public.crm_member_role(p_workspace, p_user) IS NOT NULL;
END;
$function$;

-- These helpers remain callable by authenticated users because RLS policies
-- invoke them. They are not callable anonymously. The helper that exposes a
-- raw role lookup is restricted to trusted server-side execution; the public
-- crm_is_member wrapper above remains the user-facing membership check.
REVOKE ALL ON FUNCTION public.crm_has_permission(text, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_has_permission(text, text, uuid)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.crm_is_member(text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crm_is_member(text, uuid)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_owner()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_owner()
  TO authenticated, service_role;

-- Keep raw member-role lookup server-only. crm_is_member is SECURITY DEFINER
-- and owned by postgres, so it can continue invoking this helper.
DO $block$
DECLARE
  v_signature regprocedure;
BEGIN
  v_signature := to_regprocedure('public.crm_member_role(text,uuid)');
  IF v_signature IS NOT NULL THEN
    EXECUTE format(
      'REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated',
      v_signature
    );
    EXECUTE format(
      'GRANT EXECUTE ON FUNCTION %s TO service_role',
      v_signature
    );
  END IF;
END;
$block$;

COMMIT;
