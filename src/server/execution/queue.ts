import type { SupabaseClient } from '@supabase/supabase-js'

/** Server-only PGMQ consumer. Delivery is at-least-once, so handlers must be idempotent (dedupe key is in the message). */
export interface QueueMessage { msg_id: number; read_ct: number; message: { kind: string; dedupe: string; [k: string]: unknown } }
export const MAX_ATTEMPTS = 5
export const VISIBILITY_TIMEOUT_SEC = 30
/** exponential backoff for the next visibility window after a failure (seconds), capped */
export const backoff = (readCount: number) => Math.min(300, 2 ** Math.max(0, readCount) * 5)

export async function drain(admin: SupabaseClient, handlers: Record<string, (m: QueueMessage['message']) => Promise<void>>, seen = new Set<string>()) {
  const { data, error } = await admin.rpc('zedue_dequeue', { p_vt: VISIBILITY_TIMEOUT_SEC, p_qty: 10 })
  if (error) throw new Error(`queue read failed: ${error.message}`)
  const out = { acked: 0, retried: 0, deadLettered: 0 }
  for (const m of (data ?? []) as QueueMessage[]) {
    const h = handlers[m.message.kind]
    try {
      if (!h) throw new Error(`no handler for ${m.message.kind}`)
      if (!seen.has(m.message.dedupe)) await h(m.message)
      seen.add(m.message.dedupe)
      await admin.rpc('zedue_ack', { p_msg_id: m.msg_id })
      out.acked++
    } catch {
      if (m.read_ct >= MAX_ATTEMPTS) {
        await admin.rpc('zedue_dead_letter', { p_msg_id: m.msg_id, p_message: m.message })
        out.deadLettered++
      } else out.retried++ // left unacked: it becomes visible again after the visibility timeout
    }
  }
  return out
}
