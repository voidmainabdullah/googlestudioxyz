import type { SupabaseClient } from '@supabase/supabase-js'

/** Who server work is done for: a verified request (Ctx) or a webhook that resolved its user from a connection row. */
export interface Actor {
  admin: SupabaseClient
  userId: string
}
