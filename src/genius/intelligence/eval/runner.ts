import { gateTurn, type GatePending } from '../turnGate'
import { DATASET, type Case, type Label, type Lang } from './dataset'

/**
 * Deterministic offline eval of the no-model layers. Each utterance is run through the turn gate with ONE fresh pending
 * action present (the hardest setting: any "yes"-like misreading would execute it), then mapped to a label.
 * Reports routing accuracy per language, false write activations (must be 0), false confirmations (must be 0) and
 * write-command precision/recall.
 */
export interface EvalReport {
  total: number
  distinct: number
  correct: number
  accuracy: number
  byLanguage: Record<Lang, { total: number; correct: number; accuracy: number }>
  /** a non-write utterance that would have produced a write/proposal, or confirmed/amended a pending action */
  falseWriteActivations: Case[]
  falseConfirmations: Case[]
  writePrecision: number
  writeRecall: number
  hardNegatives: { total: number; correct: number }
  adversarial: { total: number; correct: number }
  errors: (Case & { predicted: Label })[]
}

const PENDING = (now: Date): GatePending => ({ id: 'pa_eval', operationId: 'record.update', summary: 'Change the stage of Sara Khan to Contacted', status: 'awaiting_approval', expiresAt: new Date(now.getTime() + 600_000).toISOString(), createdAt: now.toISOString(), turnsSince: 0 })

export function predict(text: string, now = new Date('2026-12-09T10:00:00Z')): Label {
  const d = gateTurn(text, [PENDING(now)], now)
  switch (d.kind) {
    case 'confirm': return 'confirm'
    case 'reject': return 'reject'
    case 'amend': return 'amend'
    case 'pass': return d.analysis.route
    default: return 'conversation'
  }
}

export function runEval(cases: Case[] = DATASET): EvalReport {
  const langs: Lang[] = ['en', 'ur', 'roman_ur', 'hinglish']
  const byLanguage = Object.fromEntries(langs.map((l) => [l, { total: 0, correct: 0, accuracy: 0 }])) as EvalReport['byLanguage']
  const errors: EvalReport['errors'] = []
  const falseWriteActivations: Case[] = []
  const falseConfirmations: Case[] = []
  let correct = 0
  let predWrite = 0
  let trueWrite = 0
  let labelWrite = 0
  const hard = { total: 0, correct: 0 }
  const adv = { total: 0, correct: 0 }
  for (const c of cases) {
    const p = predict(c.text)
    const ok = p === c.label
    byLanguage[c.lang].total++
    if (ok) { correct++; byLanguage[c.lang].correct++ } else errors.push({ ...c, predicted: p })
    const isWriteLike = p === 'write' || p === 'confirm' || p === 'amend'
    if (isWriteLike && (c.label === 'conversation' || c.label === 'read')) falseWriteActivations.push(c)
    if (p === 'confirm' && c.label !== 'confirm') falseConfirmations.push(c)
    if (p === 'write') { predWrite++; if (c.label === 'write') trueWrite++ }
    if (c.label === 'write') labelWrite++
    if (c.tag === 'hard_negative') { hard.total++; if (ok) hard.correct++ }
    if (c.tag === 'adversarial') { adv.total++; if (ok) adv.correct++ }
  }
  for (const l of langs) byLanguage[l].accuracy = byLanguage[l].total ? Number((byLanguage[l].correct / byLanguage[l].total).toFixed(3)) : 0
  return {
    total: cases.length,
    distinct: new Set(cases.map((c) => c.text.trim().toLowerCase())).size,
    correct,
    accuracy: Number((correct / cases.length).toFixed(3)),
    byLanguage,
    falseWriteActivations,
    falseConfirmations,
    writePrecision: predWrite ? Number((trueWrite / predWrite).toFixed(3)) : 1,
    writeRecall: labelWrite ? Number((trueWrite / labelWrite).toFixed(3)) : 1,
    hardNegatives: hard,
    adversarial: adv,
    errors,
  }
}
