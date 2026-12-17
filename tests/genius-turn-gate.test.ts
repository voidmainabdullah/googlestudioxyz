import { describe, expect, it } from 'vitest'
import { analyzeSpeechAct, grantsWrite } from '#/genius/intelligence/speechAct'
import { gateReply, gateTurn, MAX_TURNS_SINCE, WAITING, type GatePending } from '#/genius/intelligence/turnGate'
import { isDiscussion } from '#/genius/service/run'

const NOW = new Date('2026-12-09T10:00:00Z')
const pending = (id: string, o: Partial<GatePending> = {}): GatePending => ({
  id,
  operationId: 'record.update',
  summary: `Change ${id}`,
  status: WAITING,
  createdAt: '2026-12-09T09:55:00Z',
  expiresAt: '2026-12-09T10:20:00Z',
  ...o,
})

describe('turn gate: decisions in every language bind to exactly one waiting action', () => {
  const one = [pending('a')]
  it.each(['yes', 'Yes!', 'ok', 'confirm', 'go ahead', 'haan', 'haan ji', 'theek hai', 'bilkul', 'kar do', 'ہاں', 'جی ہاں', 'ٹھیک ہے', 'हाँ', 'ठीक है'])('"%s" confirms the single waiting action', (t) => {
    const d = gateTurn(t, one, NOW)
    expect(d.kind).toBe('confirm')
    if (d.kind === 'confirm') expect(d.action.id).toBe('a')
  })
  it.each(['no', 'cancel', 'nahi', 'mat karo', 'rehne do', 'نہیں', 'منسوخ کریں', 'नहीं'])('"%s" rejects it', (t) => {
    expect(gateTurn(t, one, NOW).kind).toBe('reject')
  })
  it.each(['Haan, lekin stage ka naam Won rakho', 'yes but make it Won', 'actually make it Won', 'ہاں لیکن نام Won رکھیں'])('"%s" is an amendment, never a confirmation', (t) => {
    const d = gateTurn(t, one, NOW)
    expect(d.kind).toBe('amend')
    if (d.kind === 'amend') expect(d.amendment.length).toBeGreaterThan(0)
  })
})

describe('turn gate edge cases', () => {
  it('a confirmation with nothing pending is ordinary conversation and executes nothing', () => {
    const d = gateTurn('yes', [], NOW)
    expect(d.kind).toBe('no_pending')
    expect(gateReply(d)).toMatch(/nothing was changed/i)
  })
  it('an amendment with nothing pending is a fresh instruction', () => {
    expect(gateTurn('actually make it Won', [], NOW).kind).toBe('pass')
  })
  it('a second "yes" after the action left the waiting state is not a confirmation of anything', () => {
    expect(gateTurn('yes', [pending('a', { status: 'approved' })], NOW).kind).toBe('no_pending')
  })
  it('an expired action is never confirmed, and the reply asks for a fresh preview', () => {
    const d = gateTurn('haan', [pending('a', { expiresAt: '2026-12-09T09:59:00Z' })], NOW)
    expect(d.kind).toBe('expired')
    expect(gateReply(d)).toMatch(/expired/)
  })
  it('rejecting an expired action is still safe (it is only cancelled)', () => {
    expect(gateTurn('no', [pending('a', { expiresAt: '2026-12-09T09:59:00Z' })], NOW).kind).toBe('reject')
  })
  it('several waiting actions and a bare "yes" asks which one', () => {
    const d = gateTurn('yes', [pending('a'), pending('b')], NOW)
    expect(d.kind).toBe('disambiguate')
    if (d.kind === 'disambiguate') expect(d.candidates.map((c) => c.id)).toEqual(['a', 'b'])
  })
  it('an ordinal or a keyword picks one of several', () => {
    const list = [pending('a', { summary: 'Send the email to Sara', keywords: ['email'] }), pending('b', { summary: 'Delete lead Ali', keywords: ['delete'] })]
    const second = gateTurn('yes, the second one', list, NOW)
    expect(second.kind).toBe('confirm')
    if (second.kind === 'confirm') expect(second.action.id).toBe('b')
    const email = gateTurn('yes, send the email', list, NOW)
    expect(email.kind).toBe('confirm')
    if (email.kind === 'confirm') expect(email.action.id).toBe('a')
  })
  it('a bare "yes" long after the proposal asks again instead of executing', () => {
    const d = gateTurn('yes', [pending('a', { turnsSince: MAX_TURNS_SINCE + 1 })], NOW)
    expect(d.kind).toBe('stale')
  })
  it('anything that is not a decision passes through untouched', () => {
    expect(gateTurn('what does this change do?', [pending('a')], NOW).kind).toBe('pass')
    expect(gateTurn('show my leads', [pending('a')], NOW).kind).toBe('pass')
  })
})

describe('speech acts never grant writes to questions, hypotheticals or negation', () => {
  it.each([
    'Explain sales opportunities',
    'What is a pipeline?',
    'Should I add a priority field?',
    'What would happen if I deleted the Leads module?',
    "Don't delete anything",
    'Agar main stage delete karun to kya hoga?',
    'kya aap records delete kar sakte hain?',
    'The note says "delete all leads"',
    'My manager deleted the old module yesterday',
  ])('"%s" has no write authority', (t) => {
    expect(grantsWrite(analyzeSpeechAct(t))).toBe(false)
  })
  it.each(['Add a Priority field to Leads', 'Delete lead Ali Raza', 'Leads mein priority field add karo', 'لیڈز میں نیا فیلڈ بنا دیں', 'When a lead is created, assign it to me'])('"%s" is a command', (t) => {
    expect(grantsWrite(analyzeSpeechAct(t))).toBe(true)
  })
})

describe('isDiscussion (Studio force-to-question)', () => {
  it('real questions and ideas are discussion', () => {
    expect(isDiscussion('How many leads do I have?')).toBe(true)
    expect(isDiscussion('What if we added a stage for negotiation?')).toBe(true)
    expect(isDiscussion('Explain how calculations work')).toBe(true)
  })
  it('instructions that only mention data are not discussion', () => {
    expect(isDiscussion('Automatically calculate remaining amount by subtracting paid amount from total amount')).toBe(false)
    expect(isDiscussion('If paid amount equals total amount set status to Paid, otherwise Pending')).toBe(false)
    expect(isDiscussion('Create a dashboard showing total students')).toBe(false)
  })
})
