import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { backoff, drain, MAX_ATTEMPTS } from '#/server/execution/queue'

const sql = readFileSync('supabase/migrations/0650_pgmq_queues_executions.sql', 'utf8')

describe('0650 migration (static; not applied to any database)', () => {
  it('creates queues, outbox trigger and RLS-protected run ledger', () => {
    expect(sql).toMatch(/CREATE EXTENSION IF NOT EXISTS pgmq/)
    expect(sql).toMatch(/pgmq\.create\('zedue_events'\)/)
    expect(sql).toMatch(/AFTER INSERT ON public\.payment_webhook_events/)
    expect(sql).toMatch(/execution_runs ENABLE ROW LEVEL SECURITY/)
    expect(sql).toMatch(/UNIQUE \(workspace_id, idempotency_key\)/)
  })
  it('only grants queue functions to service_role', () => {
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION[\s\S]*FROM PUBLIC, anon, authenticated/)
    expect(sql).not.toMatch(/GRANT[^;]*TO (anon|authenticated|PUBLIC)/i)
    expect(sql.match(/SECURITY DEFINER SET search_path/g)!.length).toBeGreaterThanOrEqual(6)
  })
})

const fake = (rows: { msg_id: number; read_ct: number; message: any }[]) => {
  const calls: [string, any][] = []
  return { calls, admin: { rpc: async (fn: string, args: any) => { calls.push([fn, args]); return fn === 'zedue_dequeue' ? { data: rows, error: null } : { data: true, error: null } } } as any }
}
describe('queue consumer', () => {
  it('acks successes, retries failures, dead-letters poison messages, dedupes', async () => {
    const ok = { kind: 'a', dedupe: 'd1' }
    const { admin, calls } = fake([{ msg_id: 1, read_ct: 1, message: ok }, { msg_id: 2, read_ct: 1, message: ok }, { msg_id: 3, read_ct: 1, message: { kind: 'bad', dedupe: 'd3' } }, { msg_id: 4, read_ct: MAX_ATTEMPTS, message: { kind: 'bad', dedupe: 'd4' } }])
    let ran = 0
    const r = await drain(admin, { a: async () => void ran++ })
    expect(ran).toBe(1)
    expect(r).toEqual({ acked: 2, retried: 1, deadLettered: 1 })
    expect(calls.filter(([f]) => f === 'zedue_dead_letter')).toHaveLength(1)
  })
  it('backoff is exponential and capped', () => { expect(backoff(1)).toBe(10); expect(backoff(20)).toBe(300) })
})
