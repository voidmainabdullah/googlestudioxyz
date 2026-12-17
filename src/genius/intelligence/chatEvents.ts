import { z } from 'zod'

/**
 * Typed, versioned chat events (spec 13). Every event carries conversationId, runId, a strictly increasing seq per run,
 * schemaVersion and a timestamp, so a client can resume after a reconnect and drop duplicates. A proposal card is rendered
 * ONLY from a ProposalCreated event whose pendingActionId exists in the action store — never from model prose.
 */
export const CHAT_EVENT_SCHEMA_VERSION = 1

const base = {
  conversationId: z.string().min(1),
  runId: z.string().min(1),
  seq: z.number().int().nonnegative(),
  schemaVersion: z.literal(CHAT_EVENT_SCHEMA_VERSION),
  timestamp: z.string(),
}

export const ChatEvent = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('message.delta'), text: z.string() }),
  z.object({ ...base, type: z.literal('message.completed'), text: z.string() }),
  z.object({ ...base, type: z.literal('status'), stage: z.string(), label: z.string() }),
  z.object({ ...base, type: z.literal('clarification'), question: z.string(), options: z.array(z.string()).default([]) }),
  z.object({ ...base, type: z.literal('proposal.created'), pendingActionId: z.string().min(1), operationId: z.string(), risk: z.enum(['R0', 'R1', 'R2', 'R3', 'R4']), planHash: z.string().min(8), summary: z.string(), preview: z.unknown().optional(), expiresAt: z.string() }),
  z.object({ ...base, type: z.literal('approval.required'), pendingActionId: z.string().min(1), planHash: z.string().min(8), policy: z.string() }),
  z.object({ ...base, type: z.literal('execution.progress'), pendingActionId: z.string(), done: z.number().int(), total: z.number().int() }),
  z.object({ ...base, type: z.literal('execution.result'), pendingActionId: z.string(), status: z.enum(['verified', 'partially_applied', 'failed', 'rejected', 'expired', 'cancelled']), message: z.string(), applied: z.number().int().default(0), failed: z.number().int().default(0) }),
  z.object({ ...base, type: z.literal('error'), code: z.string(), message: z.string(), retryable: z.boolean().default(false) }),
])
export type ChatEvent = z.infer<typeof ChatEvent>
export type ChatEventType = ChatEvent['type']
type Payload<T extends ChatEventType> = Omit<Extract<ChatEvent, { type: T }>, keyof typeof base | 'type'>

export class ChatEventEmitter {
  private seq = 0
  readonly events: ChatEvent[] = []

  constructor(readonly conversationId: string, readonly runId: string, private clock: () => Date = () => new Date(), startSeq = 0) {
    this.seq = startSeq
  }

  emit<T extends ChatEventType>(type: T, payload: Payload<T>): ChatEvent {
    const ev = ChatEvent.parse({ ...payload, type, conversationId: this.conversationId, runId: this.runId, seq: this.seq++, schemaVersion: CHAT_EVENT_SCHEMA_VERSION, timestamp: this.clock().toISOString() })
    this.events.push(ev)
    return ev
  }
}

export const newRunId = () => `run_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`

/** Client-side log: applies events in order, drops duplicates and anything from an older schema, supports resume. */
export class ChatEventLog {
  private byRun = new Map<string, ChatEvent[]>()

  apply(raw: unknown): { accepted: boolean; reason?: 'invalid' | 'duplicate' | 'gap' } {
    const p = ChatEvent.safeParse(raw)
    if (!p.success) return { accepted: false, reason: 'invalid' }
    const ev = p.data
    const list = this.byRun.get(ev.runId) ?? []
    if (list.some((x) => x.seq === ev.seq)) return { accepted: false, reason: 'duplicate' }
    const expected = list.length ? list[list.length - 1].seq + 1 : 0
    if (ev.seq !== expected) return { accepted: false, reason: 'gap' }
    list.push(ev)
    this.byRun.set(ev.runId, list)
    return { accepted: true }
  }

  /** The seq to resume from after a reconnect. */
  resumeFrom(runId: string): number {
    const list = this.byRun.get(runId)
    return list?.length ? list[list.length - 1].seq + 1 : 0
  }

  events(runId: string): ChatEvent[] {
    return [...(this.byRun.get(runId) ?? [])]
  }

  /** The assistant text so far for this run (deltas, or the completed message). */
  text(runId: string): string {
    const evs = this.events(runId)
    const done = evs.find((e) => e.type === 'message.completed')
    if (done && done.type === 'message.completed') return done.text
    return evs.map((e) => (e.type === 'message.delta' ? e.text : '')).join('')
  }
}

/** Server-side resume: everything after `fromSeq` for this run, in order. */
export const eventsSince = (events: ChatEvent[], runId: string, fromSeq: number) => events.filter((e) => e.runId === runId && e.seq >= fromSeq).sort((a, b) => a.seq - b.seq)

/** The ONLY gate for rendering an approval card: the event is valid and its pending action exists, is awaiting approval, and has the same hash. */
export async function renderableProposal(raw: unknown, lookup: (id: string) => Promise<{ status: string; planHash: string; conversationId: string } | null>): Promise<boolean> {
  const p = ChatEvent.safeParse(raw)
  if (!p.success || (p.data.type !== 'proposal.created' && p.data.type !== 'approval.required')) return false
  const a = await lookup(p.data.pendingActionId)
  return !!a && a.status === 'awaiting_approval' && a.planHash === p.data.planHash && a.conversationId === p.data.conversationId
}
