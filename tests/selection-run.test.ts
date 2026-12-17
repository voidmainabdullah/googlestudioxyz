import { beforeEach, describe, expect, it } from 'vitest'
import { runGenius } from '#/genius/service/run'
import type { GenerateWire, Transport } from '#/genius/ai/wire'
import { SAMPLE_BLUEPRINT } from '#/genius/sampleBlueprint'
import type { GeniSelection } from '#/genius/selection'
import { resetWorld, WS } from './helpers'

const email: GeniSelection = { kind: 'field', moduleId: 'residents', fieldId: 'email', label: 'Email', config: { type: 'email', required: false } }

/** records the requests the run sends and then fails them, which is all these tests need to look at */
function capture() {
  const sent: GenerateWire[] = []
  const t: Transport = async (req) => {
    sent.push(req)
    return { ok: false, code: 'unavailable', message: 'stop here', retryable: false }
  }
  return { sent, t }
}

describe('selection: from the preview to the generate request', () => {
  beforeEach(() => resetWorld())

  it('a design being refined goes to the model with the selection, its brief and the current design', async () => {
    const { sent, t } = capture()
    await runGenius({ workspaceId: WS, request: 'make this required', selections: [email], baseBlueprint: SAMPLE_BLUEPRINT }, { transport: t })
    expect(sent.length).toBeGreaterThan(0)
    const v = sent[0]!.variable
    expect(sent[0]!.kind).toBe('blueprint')
    expect(v.currentDesign).toContain('"residents"')
    expect(v.architect).toMatch(/SELECTED TARGET/)
    // the target is resolved against the design (blueprint ids), so the brief names it and does not call it unresolved
    expect(v.architect).toContain('Email')
    expect(v.architect).not.toMatch(/does not exist in this workspace|\(not found\)/)
    expect(v.architect).toContain('module "Residents" (id residents')
    expect(JSON.stringify(v.selections)).toContain('email')
  })

  it('without a selection nothing about a design or a target is sent', async () => {
    const { sent, t } = capture()
    await runGenius({ workspaceId: WS, request: 'create a CRM for a hostel with rooms and guests', destination: { mode: 'new' as const } }, { transport: t })
    const v = sent[0]?.variable
    expect(v?.currentDesign).toBeUndefined()
    expect(v?.architect ?? '').not.toMatch(/applies to exactly/)
  })
})
