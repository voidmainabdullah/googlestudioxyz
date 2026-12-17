import { z } from 'zod'
import { analyzeSpeechAct, grantsWrite, normalizeMessage, type Capability, type SpeechAct, type SpeechAnalysis } from './speechAct'
import { effectiveRisk, isMutation, operationById, permitted, type Effect, type OperationDefinition, type PermissionMap, type Risk } from './operations'

/**
 * Authority verifier. The conversation model may call request_capability(); the server decides:
 *   1. the request parses (unknown keys, authority or risk fields from the model are rejected, not trusted);
 *   2. the operation is registered (unknown operations are refused);
 *   3. the quoted evidence really is in the SOURCE user message (same immutable message id), not in an assistant turn,
 *      a memory, a note or a retrieved document;
 *   4. the user's words carry write authority for a mutation (not a question, hypothetical, negation or recommendation);
 *   5. Discuss-only mode is off for any mutation;
 *   6. the caller's role holds the operation's permission.
 * Effect, risk and approval come from the registry only.
 */
export const SPEECH_ACTS = ['chat', 'ask', 'ask_how', 'recommend', 'command', 'confirm', 'reject', 'amend', 'supply_detail', 'recall'] as const
export const CAPABILITIES = ['conversation', 'intelligence', 'knowledge', 'memory', 'builder', 'operations', 'automation', 'integration'] as const

export const EntityReferenceHint = z.object({ text: z.string().max(200), kind: z.enum(['record', 'module', 'field', 'person', 'workflow', 'other']).optional() }).strict()

export const CapabilityRequest = z
  .object({
    requestId: z.string().min(1).max(80),
    speechAct: z.enum(SPEECH_ACTS),
    capability: z.enum(CAPABILITIES),
    operationId: z.string().min(1).max(80),
    evidence: z.object({ quote: z.string().min(1).max(500), sourceMessageId: z.string().min(1).max(80) }).strict(),
    targetHints: z.array(EntityReferenceHint).max(20).default([]),
    missing: z.array(z.string().max(200)).max(10).default([]),
    dependsOn: z.array(z.string().max(80)).max(10).default([]),
    params: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
export type CapabilityRequest = z.infer<typeof CapabilityRequest>

/** The JSON schema of request_capability as offered to the model (no authority, tenant, risk or effect fields exist in it). */
export const REQUEST_CAPABILITY_TOOL = {
  name: 'request_capability',
  description:
    'Ask the application to prepare an action for the user (a CRM change, a workflow, an email or a meeting). Use it ONLY when the user clearly asked for that action in their latest message. Quote the exact words of the user that ask for it. The application validates it and shows the user a preview; nothing is done by calling it.',
  parameters: {
    type: 'object',
    properties: {
      requestId: { type: 'string' },
      speechAct: { type: 'string', enum: [...SPEECH_ACTS] },
      capability: { type: 'string', enum: [...CAPABILITIES] },
      operationId: { type: 'string', description: 'One registered operation id, e.g. record.update, builder.modify_schema, automation.create_workflow, integration.send_email' },
      evidence: { type: 'object', properties: { quote: { type: 'string' }, sourceMessageId: { type: 'string' } }, required: ['quote', 'sourceMessageId'] },
      targetHints: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, kind: { type: 'string' } }, required: ['text'] } },
      missing: { type: 'array', items: { type: 'string' } },
      dependsOn: { type: 'array', items: { type: 'string' } },
      params: { type: 'object' },
    },
    required: ['requestId', 'speechAct', 'capability', 'operationId', 'evidence'],
  },
} as const

export interface SourceMessage {
  id: string
  text: string
  /** only the authenticated user's own message can authorize anything */
  role: 'user' | 'assistant' | 'memory' | 'retrieved' | 'tool'
}

export type AuthorityFailure =
  | 'schema'
  | 'unknown_operation'
  | 'capability_mismatch'
  | 'wrong_source'
  | 'fabricated_evidence'
  | 'not_a_command'
  | 'discuss_only'
  | 'permission_denied'

export type Posture = 'discuss' | 'clarify' | 'command' | 'read'

export type AuthorityResult =
  | { ok: true; request: CapabilityRequest; operation: OperationDefinition; effect: Effect; risk: Risk; posture: Posture; analysis: SpeechAnalysis; disagreement: boolean }
  | { ok: false; reason: AuthorityFailure; message: string; analysis?: SpeechAnalysis; disagreement?: boolean }

const flat = (s: string) => normalizeMessage(s).replace(/[^\p{L}\p{N}@.\s]/gu, ' ').replace(/\s+/g, ' ').trim()

/** Does the quote appear in the message (case, punctuation and spacing ignored)? A paraphrase is not evidence. */
export function quoteInMessage(quote: string, message: string): boolean {
  const q = flat(quote)
  return q.length >= 2 && flat(message).includes(q)
}

const COMPATIBLE: Record<Capability, Capability[]> = {
  conversation: ['conversation'],
  knowledge: ['knowledge', 'conversation'],
  memory: ['memory'],
  intelligence: ['intelligence'],
  builder: ['builder'],
  operations: ['operations'],
  automation: ['automation', 'integration'],
  integration: ['integration', 'automation'],
}

export function validateCapabilityRequest(raw: unknown, ctx: { source: SourceMessage; discussOnly?: boolean; permissions?: PermissionMap; targetCount?: number }): AuthorityResult {
  const parsed = CapabilityRequest.safeParse(raw)
  if (!parsed.success) return { ok: false, reason: 'schema', message: 'The capability request was malformed.' }
  const req = parsed.data
  const operation = operationById(req.operationId)
  if (!operation) return { ok: false, reason: 'unknown_operation', message: `“${req.operationId.slice(0, 60)}” is not something this assistant can do.` }
  if (!COMPATIBLE[req.capability].includes(operation.capability)) return { ok: false, reason: 'capability_mismatch', message: 'The requested capability does not match the operation.' }
  if (ctx.source.role !== 'user' || req.evidence.sourceMessageId !== ctx.source.id) return { ok: false, reason: 'wrong_source', message: 'Only your own latest message can authorize an action.' }
  if (!quoteInMessage(req.evidence.quote, ctx.source.text)) return { ok: false, reason: 'fabricated_evidence', message: 'The quoted instruction is not in your message.' }

  const analysis = analyzeSpeechAct(ctx.source.text)
  const risk = effectiveRisk(operation, ctx.targetCount ?? 1)
  if (!isMutation(operation)) {
    return { ok: true, request: req, operation, effect: operation.effect, risk, posture: operation.effect === 'read' ? 'read' : 'discuss', analysis, disagreement: false }
  }
  // the model thinks the user commanded a change; the user's words must agree
  const modelSaysCommand = req.speechAct === 'command' || req.speechAct === 'amend'
  if (!grantsWrite(analysis) || !modelSaysCommand) {
    return { ok: false, reason: 'not_a_command', message: 'This reads as a question or a discussion, so nothing will be changed.', analysis, disagreement: modelSaysCommand }
  }
  // the evidence must be the instruction itself, not some other part of the message ("don't delete" quoted as "delete")
  if (analysis.negated || analysis.hypothetical) return { ok: false, reason: 'not_a_command', message: 'That instruction was negated or hypothetical.', analysis, disagreement: true }
  if (ctx.discussOnly) return { ok: false, reason: 'discuss_only', message: 'Discuss-only mode is on, so I will explain but not change anything.', analysis }
  if (!permitted(operation, ctx.permissions)) return { ok: false, reason: 'permission_denied', message: 'Your role does not allow this action.', analysis }
  const posture: Posture = req.missing.length ? 'clarify' : 'command'
  return { ok: true, request: req, operation, effect: operation.effect, risk, posture, analysis, disagreement: false }
}

/**
 * For tool-calling paths that do not use request_capability (Geni's native tools): may this turn use a mutation at all?
 * The answer depends only on the user's latest message, never on assistant turns, memories or retrieved text (I5, I6, I11).
 */
export function turnWriteAuthority(message: string, o: { discussOnly?: boolean } = {}): { allowed: boolean; analysis: SpeechAnalysis; reason?: AuthorityFailure } {
  const analysis = analyzeSpeechAct(message)
  if (o.discussOnly) return { allowed: false, analysis, reason: 'discuss_only' }
  if (!grantsWrite(analysis)) return { allowed: false, analysis, reason: 'not_a_command' }
  return { allowed: true, analysis }
}

export type { SpeechAct }
