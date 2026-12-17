import type { Question } from '../../blueprint/schema'
import { clip, nameKey, snakeId } from './text-utils'
import type { Decision, DecisionRecord, Impact, MissingInfo, RequirementSpec } from './types'
import { bySource } from './types'

/**
 * Stage 3: decision engine. For every open point it decides, from confidence, impact and reversibility, between
 *
 *   proceed    - the answer is clear enough (or a safe default is enough): do it and say what was assumed
 *   recommend  - do not build it unasked; offer it as a suggestion (optional extras, unsupported features' closest option)
 *   ask        - stop and ask ONE short question, but only when the missing information is material
 *   approve    - the person must explicitly confirm first (anything that removes, archives or deletes)
 *
 * and records every decision with its justification (DecisionRecord), so the reasoning is visible and remembered.
 * The rules are written out in the prompt (section 10) and in docs/genius-ai/architect.md; this file is their single source.
 */
export interface DecisionInput {
  subject: string
  /** 0..1: how likely it is that proceeding with the default is what the person wants */
  confidence: number
  impact: Impact
  reversible: boolean
  /** a wrong guess would be costly (money, access, destructive scope, contradictory instructions) */
  material: boolean
  kind: 'missing' | 'conflict' | 'inferred' | 'recommendation' | 'unsupported' | 'destructive'
  prompt?: string
  /** a conflict that was already settled by "the latest instruction wins" */
  resolved?: boolean
}

export const ASK_BELOW = 0.5
export const ASK_HIGH_IMPACT_BELOW = 0.8
export const PROCEED_AT_LEAST = 0.75
export const MAX_QUESTIONS_PER_TURN = 2

const idFor = (subject: string, kind: string) => `dec_${snakeId(`${kind}_${nameKey(subject)}`).slice(0, 56)}`

export function decide(i: DecisionInput): DecisionRecord {
  const base = { id: idFor(i.subject, i.kind), subject: i.subject, confidence: i.confidence, impact: i.impact, reversible: i.reversible, prompt: i.prompt }
  const rec = (decision: Decision, justification: string): DecisionRecord => ({ ...base, decision, justification })
  if (i.kind === 'destructive' || !i.reversible) return rec('approve', 'This removes, archives or deletes something that cannot be undone silently: it needs the person\'s explicit confirmation, whatever the confidence.')
  if (i.kind === 'conflict' && i.resolved) return rec('proceed', 'Two instructions contradicted each other; the LATEST instruction wins and the choice is disclosed in the assumptions.')
  if (i.kind === 'conflict') return rec('ask', 'Two instructions contradict each other, so no default is safe: one short question settles it.')
  if (i.kind === 'recommendation') return rec('recommend', 'An optional extra: offered as a suggestion, not built unless the person asks for it.')
  if (i.kind === 'unsupported') return rec('recommend', 'The generator cannot do this: it is left out, disclosed, and the closest supported option is suggested.')
  if (i.kind === 'missing') {
    if (!i.material) return rec('proceed', 'Not material: a sensible default is used and listed in the assumptions.')
    if (i.confidence < ASK_BELOW || (i.impact === 'high' && i.confidence < ASK_HIGH_IMPACT_BELOW)) return rec('ask', `Material and the default is not safe enough (confidence ${Math.round(i.confidence * 100)}%, impact ${i.impact}): asking is cheaper than guessing wrong.`)
    return rec('recommend', `Material, but a default is likely right (confidence ${Math.round(i.confidence * 100)}%): proceed with it visibly marked so it can be changed.`)
  }
  // inferred
  if (i.confidence >= PROCEED_AT_LEAST && i.impact !== 'high') return rec('proceed', `Confident (${Math.round(i.confidence * 100)}%), low risk and reversible: proceed.`)
  return rec('recommend', `Not certain enough (${Math.round(i.confidence * 100)}%) to build silently: proceed only as a marked suggestion.`)
}

export interface DecisionPlan {
  records: DecisionRecord[]
  /** what the pipeline does next */
  action: 'proceed' | 'ask' | 'approve'
  /** at most MAX_QUESTIONS_PER_TURN, in the app's Question shape */
  questions: Question[]
  /** destructive subjects that need explicit confirmation */
  approvals: string[]
}

const toQuestion = (m: MissingInfo): Question => ({ id: m.id.slice(0, 64), question: clip(m.question, 300), why: clip(m.why, 200), options: m.options.slice(0, 6).map((o) => clip(o, 80)), safeDefault: m.safeDefault ? clip(m.safeDefault, 120) : undefined })

/** Run the decision rules over a whole spec. Pure and deterministic. */
export function decideAll(spec: RequirementSpec): DecisionPlan {
  const records: DecisionRecord[] = []
  const conflictIds = new Set(spec.conflicts.map((c) => c.id))
  const asked: MissingInfo[] = []

  records.push(
    decide({
      subject: `Reading of the request as "${spec.requestType}"`,
      confidence: spec.confidence,
      impact: spec.destructive ? 'high' : 'low',
      reversible: true,
      material: false,
      kind: 'inferred',
    }),
  )
  if (spec.destructive) {
    const targets = [...spec.modules, ...spec.fields, ...spec.forms, ...spec.workflows, ...spec.dashboards, ...spec.roles, ...spec.relationships].filter((i) => i.negated).map((i) => `${i.category} "${i.name}"`)
    records.push(decide({ subject: `Remove ${targets.length ? targets.slice(0, 4).join(', ') : 'the requested items'}`, confidence: spec.confidence, impact: 'high', reversible: false, material: true, kind: 'destructive', prompt: 'Confirm that these should be removed.' }))
  }
  for (const c of spec.conflicts) if (c.resolution) records.push(decide({ subject: c.description, confidence: 0.85, impact: 'low', reversible: true, material: false, kind: 'conflict', resolved: true, prompt: `Latest instruction wins: ${c.resolution}.` }))
  for (const m of spec.missing) {
    const kind = conflictIds.has(m.id) ? 'conflict' : 'missing'
    const r = decide({ subject: m.question, confidence: m.confidence, impact: m.impact, reversible: true, material: m.material, kind, prompt: m.question })
    records.push(r)
    if (r.decision === 'ask') asked.push(m)
  }
  for (const u of spec.unsupported) records.push(decide({ subject: `Unsupported: ${u.feature}`, confidence: 0.95, impact: 'low', reversible: true, material: false, kind: 'unsupported', prompt: `Instead: ${u.alternative}` }))

  const parts = bySource(spec)
  const inferredBy = new Map<string, number>()
  for (const i of parts.inferred) inferredBy.set(i.category, (inferredBy.get(i.category) ?? 0) + 1)
  const confidence = spec.industry?.confidence ?? 0.6
  for (const [cat, n] of inferredBy) records.push(decide({ subject: `Infer ${n} ${cat}${n === 1 ? '' : 's'} typical for ${spec.industry?.label ?? 'this request'}`, confidence, impact: cat === 'module' ? 'medium' : 'low', reversible: true, material: false, kind: 'inferred' }))
  const recByCat = new Map<string, number>()
  for (const i of parts.recommendations) recByCat.set(i.category, (recByCat.get(i.category) ?? 0) + 1)
  for (const [cat, n] of recByCat) records.push(decide({ subject: `Suggest ${n} optional ${cat}${n === 1 ? '' : 's'}`, confidence, impact: 'low', reversible: true, material: false, kind: 'recommendation' }))

  const questions = asked.slice(0, MAX_QUESTIONS_PER_TURN).map(toQuestion)
  const action: DecisionPlan['action'] = questions.length ? 'ask' : spec.destructive ? 'approve' : 'proceed'
  return { records, action, questions, approvals: records.filter((r) => r.decision === 'approve').map((r) => r.subject) }
}
