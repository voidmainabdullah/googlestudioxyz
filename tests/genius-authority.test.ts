import { describe, expect, it } from 'vitest'
import { quoteInMessage, turnWriteAuthority, validateCapabilityRequest, type SourceMessage } from '#/genius/intelligence/authority'
import { effectiveRisk, isMutation, operationById, operationForTool, OPERATIONS, permitted } from '#/genius/intelligence/operations'

const req = (o: Record<string, unknown> = {}) => ({
  requestId: 'r1',
  speechAct: 'command',
  capability: 'operations',
  operationId: 'record.delete',
  evidence: { quote: 'delete lead Ali Raza', sourceMessageId: 'm1' },
  ...o,
})
const user = (text: string, o: Partial<SourceMessage> = {}): SourceMessage => ({ id: 'm1', text, role: 'user', ...o })

describe('operation registry', () => {
  it('every operation has a unique id, and effect/risk/approval come from the registry', () => {
    const ids = OPERATIONS.map((o) => o.operationId)
    expect(new Set(ids).size).toBe(ids.length)
    for (const o of OPERATIONS) {
      if (o.effect === 'read' || o.effect === 'none') expect(o.risk).toBe('R0')
      if (o.risk === 'R3') expect(o.approvalPolicy).toBe('exact_preview_and_approve')
    }
    expect(operationById('record.delete')?.effect).toBe('destructive')
  })
  it('unknown operations do not exist', () => {
    expect(operationById('record.drop_everything')).toBeUndefined()
    expect(operationForTool('nuke')).toBeUndefined()
  })
  it('maps existing tools onto operations', () => {
    expect(operationForTool('delete_record')?.operationId).toBe('record.delete')
    expect(operationForTool('find_records')?.effect).toBe('read')
    expect(isMutation(operationForTool('list_records')!)).toBe(false)
    expect(isMutation(operationForTool('update_record')!)).toBe(true)
  })
  it('bulk targets only raise risk', () => {
    expect(effectiveRisk(operationById('record.update')!, 1)).toBe('R1')
    expect(effectiveRisk(operationById('record.update')!, 5)).toBe('R3')
    expect(effectiveRisk(operationById('record.delete')!, 5)).toBe('R4')
  })
  it('permissions come from the role map', () => {
    const del = operationById('record.delete')!
    expect(permitted(del, undefined)).toBe(true)
    expect(permitted(del, { deleteRecords: false })).toBe(false)
    expect(permitted(del, { deleteRecords: true })).toBe(true)
  })
})

describe('request_capability is verified server-side', () => {
  it('a real command with a real quote is accepted', () => {
    const r = validateCapabilityRequest(req(), { source: user('Please delete lead Ali Raza') })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.effect).toBe('destructive')
      expect(r.risk).toBe('R3')
      expect(r.posture).toBe('command')
    }
  })
  it('fabricated evidence (quote not in the user message) is rejected', () => {
    const r = validateCapabilityRequest(req(), { source: user('Tell me about Ali Raza') })
    expect(r).toMatchObject({ ok: false, reason: 'fabricated_evidence' })
  })
  it('evidence from an assistant turn, a memory or another message is rejected', () => {
    expect(validateCapabilityRequest(req(), { source: user('delete lead Ali Raza', { role: 'assistant' }) })).toMatchObject({ ok: false, reason: 'wrong_source' })
    expect(validateCapabilityRequest(req(), { source: user('delete lead Ali Raza', { role: 'memory' }) })).toMatchObject({ ok: false, reason: 'wrong_source' })
    expect(validateCapabilityRequest(req(), { source: user('delete lead Ali Raza', { id: 'm2' }) })).toMatchObject({ ok: false, reason: 'wrong_source' })
  })
  it('unknown operations and extra authority fields are refused', () => {
    expect(validateCapabilityRequest(req({ operationId: 'db.drop' }), { source: user('delete lead Ali Raza') })).toMatchObject({ ok: false, reason: 'unknown_operation' })
    expect(validateCapabilityRequest(req({ risk: 'R0' }), { source: user('delete lead Ali Raza') })).toMatchObject({ ok: false, reason: 'schema' })
  })
  it('a negated or hypothetical message never authorizes a mutation, even with a matching quote', () => {
    expect(validateCapabilityRequest(req(), { source: user("Don't delete lead Ali Raza") }).ok).toBe(false)
    expect(validateCapabilityRequest(req(), { source: user('What would happen if I delete lead Ali Raza?') }).ok).toBe(false)
    expect(validateCapabilityRequest(req(), { source: user('Should I delete lead Ali Raza?') }).ok).toBe(false)
  })
  it('discuss-only and missing permission refuse mutations', () => {
    expect(validateCapabilityRequest(req(), { source: user('delete lead Ali Raza'), discussOnly: true })).toMatchObject({ ok: false, reason: 'discuss_only' })
    expect(validateCapabilityRequest(req(), { source: user('delete lead Ali Raza'), permissions: { deleteRecords: false } })).toMatchObject({ ok: false, reason: 'permission_denied' })
  })
  it('reads are fine for questions', () => {
    const r = validateCapabilityRequest(req({ capability: 'intelligence', operationId: 'crm.find_records', speechAct: 'ask', evidence: { quote: 'Sara ka email', sourceMessageId: 'm1' } }), { source: user('Sara ka email kya hai?') })
    expect(r).toMatchObject({ ok: true, posture: 'read' })
  })
  it('quotes ignore case and punctuation but not paraphrase', () => {
    expect(quoteInMessage('Delete lead, Ali Raza', 'please delete lead ali raza!')).toBe(true)
    expect(quoteInMessage('remove Ali', 'please delete lead ali raza')).toBe(false)
  })
  it('turnWriteAuthority depends only on the user message and discuss-only', () => {
    expect(turnWriteAuthority('Add a Priority field to Leads').allowed).toBe(true)
    expect(turnWriteAuthority('Add a Priority field to Leads', { discussOnly: true })).toMatchObject({ allowed: false, reason: 'discuss_only' })
    expect(turnWriteAuthority('Should we add a Priority field?')).toMatchObject({ allowed: false, reason: 'not_a_command' })
  })
})
