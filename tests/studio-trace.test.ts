import { describe, expect, it } from 'vitest'
import { studioTrace } from '#/genius/studioTrace'
import type { StepEvent } from '#/genius/service/run'

const steps: StepEvent[] = [
  { id: 'understand', label: 'Understanding your request', status: 'done', detail: 'new build', ms: 120 },
  { id: 'clarify', label: 'Checking what I need to ask', status: 'skipped', detail: 'nothing costly is unclear' },
  { id: 'route', label: 'Choosing how to do this', status: 'done', detail: 'large model: many modules', ms: 5 },
  { id: 'design', label: 'Designing with AI', status: 'done', detail: '1200 tokens', ms: 4200 },
  { id: 'validate', label: 'Checking the design (6 stages)', status: 'running' },
]

describe('Genius Studio activity rail', () => {
  it('maps only the real pipeline steps: planning steps become the thought, work steps become chips', () => {
    const nodes = studioTrace({ steps, running: true })
    expect(nodes.map((n) => n.id)).toEqual(['thought', 'design', 'validate'])
    const thought = nodes[0]!
    expect(thought.type).toBe('reasoning')
    expect(thought.sentences).toEqual(['Understanding your request: new build.', 'Checking what I need to ask: nothing costly is unclear.', 'Deciding the best approach: Detailed approach: many modules.'])
    expect(thought.durationSeconds).toBeCloseTo(0.125)
    expect(nodes[1]).toMatchObject({ primary: 'Designing with AI', status: 'completed', secondary: '1200 words' })
    expect(nodes[2]).toMatchObject({ status: 'running' })
  })
  it('a step left running when the task stops is shown as interrupted, never as still working', () => {
    const cancelled = studioTrace({ steps, running: false, outcome: 'cancelled' })
    expect(cancelled.find((n) => n.id === 'validate')).toMatchObject({ status: 'completed' })
    expect(cancelled.find((n) => n.id === 'validate')!.details!.map((d) => d.text)).toContain('Stopped before it finished.')
    expect(studioTrace({ steps, running: false, outcome: 'failed' }).find((n) => n.id === 'validate')).toMatchObject({ status: 'failed' })
  })
  it('names configuration apply steps that only carry their id', () => {
    const nodes = studioTrace({ steps: [{ id: 'apply', label: 'apply', status: 'done' }, { id: 'verify', label: 'verify', status: 'error' }], running: false, outcome: 'failed' })
    expect(nodes.map((n) => [n.primary, n.status])).toEqual([['Applying the changes', 'completed'], ['Verifying the changes', 'failed']])
  })
})
