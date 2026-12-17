import { ApiError } from '#/server/http'

/**
 * Every CRM failure leaves the server as `{ ok: false, code, message, details }` (see respond() in server/http.ts).
 * The database raises its own SQLSTATEs (ZD401/403/404/409/422, see supabase/migrations/0450 and 0500): the message is a stable
 * code, `detail` is JSON (field errors, current version on a conflict) and `hint` is a sentence safe to show.
 */
export interface PgErrorLike {
  code?: string
  message?: string
  details?: string | null
  detail?: string | null
  hint?: string | null
}

const STATUS: Record<string, number> = { ZD401: 401, ZD403: 403, ZD404: 404, ZD409: 409, ZD422: 422 }

const MESSAGES: Record<string, string> = {
  not_authenticated: 'Please sign in again.',
  workspace_not_found: 'That workspace does not exist or you are not a member.',
  forbidden: 'Your role does not allow this.',
  field_forbidden: 'Your role cannot change one of these fields.',
  version_conflict: 'Someone else changed this in the meantime. It has been reloaded; try again.',
  id_taken: 'That id is already in use.',
  validation_failed: 'Some values are not valid.',
  record_not_found: 'That record does not exist.',
  module_not_found: 'That module does not exist.',
  record_deleted: 'That record is in the trash. Restore it before editing it.',
  restricted: 'Another record still links here, so it cannot be deleted.',
  checksum_mismatch: 'The data arrived damaged. Nothing was saved; it will be sent again.',
  batch_mismatch: 'This migration batch does not match what was sent before.',
  migration_not_found: 'That migration does not exist.',
  user_not_found: 'No account uses that email yet.',
  not_found: 'Not found.',
}

/** Codes a client may retry or resolve itself; everything else is final for that request. */
export const CONFLICT_CODES = new Set(['version_conflict', 'id_taken'])

function parseDetails(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const v = JSON.parse(raw)
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function crmError(e: PgErrorLike): ApiError {
  const code = e.code ?? ''
  const status = STATUS[code]
  if (status) {
    const key = (e.message ?? '').trim() || 'error'
    return new ApiError(status, key, (e.hint ?? '').trim() || MESSAGES[key] || 'The request was refused.', { details: parseDetails(e.details ?? e.detail) })
  }
  // the RPCs are not there: the Supabase project has not had migrations 0450-0550 applied
  if (code === 'PGRST202' || code === 'PGRST205' || code === '42883' || code === '42P01') {
    return new ApiError(503, 'database_not_ready', 'The CRM database is not set up yet: apply the Supabase migrations in supabase/migrations (0450, 0500 and 0550).', { details: {} })
  }
  if (code === '42501') return new ApiError(403, 'forbidden', MESSAGES.forbidden, { details: {} })
  if (code === 'PGRST301' || code === 'PGRST302' || code === 'PGRST303') return new ApiError(401, 'unauthorized', MESSAGES.not_authenticated, { details: {} })
  if (code === '57014') return new ApiError(504, 'db_timeout', 'The database took too long to answer. Please try again.', { details: {} })
  if (code === '23505') return new ApiError(409, 'id_taken', MESSAGES.id_taken, { details: {} })
  console.error('[crm] database error', code, (e.message ?? '').slice(0, 200))
  return new ApiError(500, 'db_error', 'The database request failed. Please try again.', { details: {} })
}
