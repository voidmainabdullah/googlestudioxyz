import { count, recordStage } from '#/server/ai/metrics'

/**
 * Decision trace (spec 14): why a turn went the way it did, without chain-of-thought and without raw secrets or personal data.
 * Counters feed the existing in-isolate metrics (surfaced to the owner by aiHealth), all prefixed `genius.`.
 */
export type FailureCategory =
  | 'false_write_activation'
  | 'unhandled_confirmation'
  | 'wrong_entity'
  | 'stale_preview'
  | 'invalid_proposal'
  | 'fabricated_evidence'
  | 'permission_denied'
  | 'execution_failed'
  | 'verification_failed'
  | 'provider_unconfirmed'
  | 'injection_flagged'
  | 'model_error'

export interface DecisionTrace {
  runId: string
  conversationId: string
  language: string
  gate: string
  speechAct: string
  route: string
  discussOnly: boolean
  toolsOffered: string[]
  modelCalls: number
  capabilityRequests: { operationId: string; outcome: string; reason?: string }[]
  pendingActionId?: string
  approval?: { outcome: string; via?: string }
  execution?: { status: string; applied: number; failed: number }
  contextSources: string[]
  injectionFlags: string[]
  failures: FailureCategory[]
  latencyMs: Record<string, number>
  startedAt: string
}

export function newTrace(runId: string, conversationId: string, startedAt = new Date().toISOString()): DecisionTrace {
  return { runId, conversationId, language: 'en', gate: 'pass', speechAct: 'chat', route: 'conversation', discussOnly: false, toolsOffered: [], modelCalls: 0, capabilityRequests: [], contextSources: [], injectionFlags: [], failures: [], latencyMs: {}, startedAt }
}

const SECRET = /\b(sk|pk|rk|whsec|ghp|xox[abp])[-_][A-Za-z0-9_-]{8,}\b|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g
const EMAIL = /[^\s@"']+@[^\s@"']+\.[a-z]{2,}/gi
const PHONE = /\+?\d[\d\s-]{8,}\d/g

/** A safe summary of tool arguments: keys and value shapes, emails/phones/secrets masked, long text truncated. */
export function redactArgs(args: unknown, depth = 0): unknown {
  if (depth > 3) return '…'
  if (typeof args === 'string') {
    const masked = args.replace(SECRET, '[secret]').replace(EMAIL, '[email]').replace(PHONE, '[phone]')
    return masked.length > 60 ? `${masked.slice(0, 57)}…` : masked
  }
  if (Array.isArray(args)) return args.length > 5 ? [...args.slice(0, 5).map((x) => redactArgs(x, depth + 1)), `…+${args.length - 5}`] : args.map((x) => redactArgs(x, depth + 1))
  if (args && typeof args === 'object') return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, /password|secret|token|key|authorization/i.test(k) ? '[redacted]' : redactArgs(v, depth + 1)]))
  return args
}

/** Close a turn: bump the pipeline counters and stage timings; returns the trace for persistence/inspection. */
export function finishTrace(t: DecisionTrace): DecisionTrace {
  count('genius.turns')
  count(`genius.route.${t.route}`)
  count(`genius.gate.${t.gate}`)
  count(`genius.lang.${t.language}`)
  if (t.modelCalls === 0) count('genius.turns_without_model')
  count('genius.model_calls', t.modelCalls)
  if (t.discussOnly) count('genius.discuss_only_turns')
  for (const c of t.capabilityRequests) count(`genius.capability.${c.outcome}`)
  if (t.pendingActionId) count('genius.proposals')
  if (t.approval) count(`genius.approval.${t.approval.outcome}`)
  if (t.execution) count(`genius.execution.${t.execution.status}`)
  for (const f of t.failures) count(`genius.failure.${f}`)
  if (t.injectionFlags.length) count('genius.injection_flagged')
  for (const [stage, ms] of Object.entries(t.latencyMs)) recordStage(`genius.${stage}`, ms)
  return t
}
