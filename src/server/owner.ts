import type { Ctx } from './context'
import { ApiError } from './http'

/**
 * Owner authorisation. Roles live in user_roles, which clients can never write. OWNER_EMAILS is a server-side bootstrap list:
 * a signed-in user whose VERIFIED email is on it is granted the owner role (once, in the database) the first time we see them.
 * The email comes from the verified token, never from the request.
 */
export async function isOwner(ctx: Ctx): Promise<boolean> {
  const { data, error } = await ctx.admin.from('user_roles').select('role').eq('user_id', ctx.userId).eq('role', 'owner').limit(1)
  if (error) throw new ApiError(500, 'db_error', 'The database request failed. Please try again.')
  if (data && data.length > 0) return true

  const email = ctx.email?.toLowerCase()
  if (email && ctx.emailConfirmed && ctx.config.ownerEmails.includes(email)) {
    const { error: insErr } = await ctx.admin.from('user_roles').upsert({ user_id: ctx.userId, role: 'owner' }, { onConflict: 'user_id,role', ignoreDuplicates: true })
    if (insErr) throw new ApiError(500, 'db_error', 'The database request failed. Please try again.')
    return true
  }
  return false
}

/** Every owner API calls this first. Non-owners get 403 and nothing else happens. */
export async function requireOwner(ctx: Ctx): Promise<void> {
  if (!(await isOwner(ctx))) throw new ApiError(403, 'forbidden', 'This area is for the product owner only.')
}
