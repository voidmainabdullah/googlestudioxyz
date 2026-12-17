import { describe, expect, it } from 'vitest'
import { ChatEventEmitter, ChatEventLog, eventsSince, renderableProposal } from '#/genius/intelligence/chatEvents'

const clock = () => new Date('2026-12-09T10:00:00Z')
const HASH = 'a'.repeat(64)

function run() {
  const em = new ChatEventEmitter('c1', 'run_1', clock)
  em.emit('status', { stage: 'think', label: 'Thinking' })
  em.emit('message.delta', { text: 'Hello ' })
  em.emit('message.delta', { text: 'there' })
  em.emit('proposal.created', { pendingActionId: 'pa_1', operationId: 'record.update', risk: 'R1', planHash: HASH, summary: 'Set Ali to Won', expiresAt: '2026-12-09T10:30:00Z' })
  em.emit('message.completed', { text: 'Hello there' })
  return em
}

describe('chat events', () => {
  it('carry run id, increasing seq and the schema version', () => {
    const em = run()
    expect(em.events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4])
    expect(em.events.every((e) => e.runId === 'run_1' && e.schemaVersion === 1 && e.conversationId === 'c1')).toBe(true)
  })
  it('the client log drops duplicates and refuses gaps', () => {
    const em = run()
    const log = new ChatEventLog()
    expect(log.apply(em.events[0])).toEqual({ accepted: true })
    expect(log.apply(em.events[0])).toEqual({ accepted: false, reason: 'duplicate' })
    expect(log.apply(em.events[2])).toEqual({ accepted: false, reason: 'gap' })
    expect(log.apply({ ...em.events[1], schemaVersion: 0 })).toEqual({ accepted: false, reason: 'invalid' })
  })
  it('resumes after a reconnect without losing or repeating text', () => {
    const em = run()
    const log = new ChatEventLog()
    log.apply(em.events[0])
    log.apply(em.events[1])
    const from = log.resumeFrom('run_1')
    expect(from).toBe(2)
    for (const e of eventsSince(em.events, 'run_1', from)) expect(log.apply(e).accepted).toBe(true)
    // a replay of the whole run after resume adds nothing
    for (const e of em.events) log.apply(e)
    expect(log.events('run_1')).toHaveLength(5)
    expect(log.text('run_1')).toBe('Hello there')
  })
  it('a proposal card renders only for a waiting action with the same hash and conversation', async () => {
    const ev = run().events[3]
    expect(await renderableProposal(ev, async () => ({ status: 'awaiting_approval', planHash: HASH, conversationId: 'c1' }))).toBe(true)
    expect(await renderableProposal(ev, async () => null)).toBe(false)
    expect(await renderableProposal(ev, async () => ({ status: 'approved', planHash: HASH, conversationId: 'c1' }))).toBe(false)
    expect(await renderableProposal(ev, async () => ({ status: 'awaiting_approval', planHash: 'b'.repeat(64), conversationId: 'c1' }))).toBe(false)
    expect(await renderableProposal(ev, async () => ({ status: 'awaiting_approval', planHash: HASH, conversationId: 'c2' }))).toBe(false)
    expect(await renderableProposal(run().events[1], async () => ({ status: 'awaiting_approval', planHash: HASH, conversationId: 'c1' }))).toBe(false)
  })
})
