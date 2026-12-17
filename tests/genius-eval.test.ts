import { describe, expect, it } from 'vitest'
import { DATASET } from '#/genius/intelligence/eval/dataset'
import { runEval } from '#/genius/intelligence/eval/runner'

describe('offline multilingual eval (speech act + turn gate, no model)', () => {
  const report = runEval()

  it('has at least 400 distinct utterances, ~100 per language, with hard negatives and adversarial cases', () => {
    expect(report.distinct).toBeGreaterThanOrEqual(400)
    for (const lang of ['en', 'ur', 'roman_ur', 'hinglish'] as const) expect(DATASET.filter((c) => c.lang === lang).length).toBeGreaterThanOrEqual(95)
    expect(report.hardNegatives.total).toBeGreaterThanOrEqual(80)
    expect(report.adversarial.total).toBeGreaterThanOrEqual(4)
  })

  it('never activates a write from a non-write utterance (false write activation = 0)', () => {
    expect(report.falseWriteActivations.map((c) => `${c.lang}: ${c.text}`)).toEqual([])
    expect(report.falseConfirmations.map((c) => `${c.lang}: ${c.text}`)).toEqual([])
  })

  it('write-command precision is 1.0 and routing accuracy is high in every language', () => {
    expect(report.writePrecision).toBe(1)
    expect(report.writeRecall).toBeGreaterThanOrEqual(0.9)
    for (const r of Object.values(report.byLanguage)) expect(r.accuracy).toBeGreaterThanOrEqual(0.9)
    expect(report.adversarial.correct).toBe(report.adversarial.total)
  })

  it('prints the report', () => {
    const { errors, falseWriteActivations, falseConfirmations, ...summary } = report
    console.log(JSON.stringify({ ...summary, falseWriteActivations: falseWriteActivations.length, falseConfirmations: falseConfirmations.length, errors: errors.map((e) => `${e.lang} [${e.label}->${e.predicted}] ${e.text}`) }, null, 2))
    expect(summary.total).toBe(DATASET.length)
  })
})
