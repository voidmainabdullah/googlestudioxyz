import { beforeEach, describe, expect, it } from 'vitest'
import { parseIntent } from '#/genius/ai/intent-parser'
import { classifyTurn } from '#/genius/intelligence/conversationGate'
import { runGenius } from '#/genius/service/run'
import { WHITELABEL_CRM_PROMPT as BRIEF } from './fixtures/whitelabel-crm-prompt'
import { resetWorld, WS } from './helpers'

describe('a long brief that opens with "build a CRM" is a build, whatever its specification mentions later', () => {
  beforeEach(() => { resetWorld() })

  it('the brief really contains the words that used to hijack it', () => {
    expect(/test d .{0,80}flow/i.test(BRIEF.replace(/\s+/g, ' '))).toBe(true)
    expect(BRIEF.length).toBeGreaterThan(1500)
  })

  it('is a new build in an empty workspace and in one that already has modules', () => {
    for (const hasModules of [false, true]) {
      const r = parseIntent(BRIEF, { hasModules, knownNames: ['Fees', 'Students'] })
      expect(r.intent).toBe('new_build')
      expect(r.readOnly).toBe(false)
    }
    expect(parseIntent(BRIEF, { hasModules: true }).signals).toContain('long-brief-opens-with-build')
  })

  it('is a write turn for the conversation gate (never a read or a chat)', () => {
    const t = classifyTurn(BRIEF, { hasModules: true })
    expect(t.mutating).toBe(true)
    expect(t.kind).toBe('build')
  })

  it('still sends a real question about a workflow to the dry-run path, and a short build to the build path', () => {
    expect(parseIntent('Simulate the lead follow-up workflow', { hasModules: true }).intent).toBe('simulate_workflow')
    expect(parseIntent('What would happen if the stale deal reminder ran today? dry run the automation', { hasModules: true }).intent).toBe('simulate_workflow')
    expect(parseIntent('Build a complete sales CRM for my agency', { hasModules: true }).intent).toBe('new_build')
  })

  it('a long brief whose opening is NOT a build is still judged by its words (no change for existing behaviour)', () => {
    const notBuild = `Please do a dry run of the stale deal workflow. ${'It should list the deals it would remind people about. '.repeat(12)} Later: build a CRM.`
    expect(parseIntent(notBuild, { hasModules: true }).intent).toBe('simulate_workflow')
  })

  it('goes to the model as a blueprint design, not to the workflow dry run', async () => {
    const seen: { kind: string; request: string }[] = []
    const transport = async (req: { kind: string; variable: { request: string } }) => {
      seen.push({ kind: req.kind, request: req.variable.request })
      return { ok: false, code: 'unavailable', message: 'stop here', retryable: true } as never
    }
    // the brief states no currency, so the one thing asked is the currency; once answered the design goes to the model
    const asked = await runGenius({ workspaceId: WS, request: BRIEF, destination: { mode: 'new' as const } }, { transport: transport as never })
    expect(asked.kind).toBe('clarify')
    expect(seen).toHaveLength(0)
    const out = await runGenius({ workspaceId: WS, request: BRIEF, destination: { mode: 'new' as const }, answers: [{ questionId: 'currency', question: 'Which currency should amounts use?', answer: 'USD', at: '2026-01-01T00:00:00.000Z' }] }, { transport: transport as never })
    expect(seen[0]?.kind).toBe('blueprint')
    expect(seen[0].request).toContain('White-Label Sales & Campaign Management CRM')
    expect(out.kind).toBe('error') // the stand-in model refused: what matters is that the build path was taken
    expect(out.intent).toBe('new_build')
  })
})
