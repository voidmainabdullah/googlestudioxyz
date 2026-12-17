import { describe, expect, it } from 'vitest'
import { classifyTurn } from '#/genius/intelligence/conversationGate'

const o = { hasModules: true, knownNames: ['Students', 'Fees'] }
const g = (m: string, x = {}) => classifyTurn(m, { ...o, ...x })

describe('conversation first', () => {
  const chat: [string, string][] = [
    ['baat sun', 'Haan, bolo. Sun raha hoon.'], ['meri baat suno', 'Haan, bolo. Sun raha hoon.'], ['sun na yaar', 'Haan, bolo. Sun raha hoon.'],
    ['اے آئی میری بات سنو', 'جی، بولیں۔ میں سن رہا ہوں۔'], ['listen', "I'm listening. Go ahead."],
    ['hey', 'Hey! What would you like to talk about?'], ['assalam o alaikum', 'Haan ji, bolo. Main kaise madad kar sakta hoon?'],
    ['I have an idea', "Sure, tell me. What's the idea?"], ['ek idea hai', 'Zaroor, batao. Idea kya hai?'],
  ]
  for (const [m, reply] of chat) it(`"${m}" -> deterministic reply, no model, no CRM, no mutation`, () => {
    const r = g(m)
    expect(r.mutating).toBe(false)
    expect(r.route).toBe('conversation')
    expect(r.reply).toBe(reply)
  })
  const talk = ['How are you?', 'What do you think about my CRM?', 'Explain how automations work', 'Can we discuss a new dashboard?', 'Help me understand workflows.', 'I want to improve my sales process.', 'What would be the best approach?', 'Discuss karte hain fees automation', 'Students ke liye Parent Phone acha rahega?', 'Fees automation kaise kaam karegi?', 'Students mein Parent Phone add kar sakte hain?', 'mujhe batao fees kya hota hai', 'Explain this to me.']
  for (const m of talk) it(`"${m}" stays conversation`, () => { const r = g(m); expect(r.mutating).toBe(false); expect(['conversation', 'brainstorm', 'question']).toContain(r.kind) })
})

describe('explicit actions reach the builder', () => {
  const act: [string, string][] = [['Add Parent Phone to Students.', 'modify'], ['Create a Fees module.', 'build'], ['Create a disabled fee-paid automation.', 'automation'], ['Students mein Parent Phone add kar do.', 'modify'], ['Fees automation create kar do.', 'automation'], ['students module banao', 'build'], ['update the lead status', 'modify'], ['طلباء میں فون فیلڈ شامل کریں', 'modify'], ['add nh hwa', 'modify'], ['mujhe parent phone field chahiye', 'modify'], ['bro parent phone field add kr students me', 'modify']]
  for (const [m] of act) it(`"${m}" is a mutation`, () => { const r = g(m); expect(r.mutating).toBe(true); expect(r.route).toBe('write') })
})

describe('read-only', () => {
  for (const m of ['Analyze my Students and Fees data.', 'Show me overdue fees.', "Summarize this month's sales.", 'overdue fees dikhao']) it(`"${m}" reads and never mutates`, () => { const r = g(m); expect(r.mutating).toBe(false); expect(r.route).toBe('read'); expect(['read', 'analysis']).toContain(r.kind) })
})

describe('Discuss Only', () => {
  it('ON + explicit create: explained, not drafted', () => { const r = g('Students mein Parent Phone add kar do.', { discussOnly: true }); expect(r.mutating).toBe(false); expect(r.suppressed).toBe(true); expect(r.route).toBe('conversation') })
  it('ON + create automation', () => { expect(g('Create a Fees module.', { discussOnly: true }).mutating).toBe(false) })
  it('ON + ordinary conversation: normal reply', () => { const r = g('baat sun', { discussOnly: true }); expect(r.reply).toBe('Haan, bolo. Sun raha hoon.'); expect(r.suppressed).toBeUndefined() })
  it('OFF + baat sun: conversation', () => { expect(g('baat sun', { discussOnly: false }).mutating).toBe(false) })
  it('OFF + explicit create: builder flow', () => { expect(g('Create a Fees module.', { discussOnly: false }).mutating).toBe(true) })
})

describe('language variants', () => {
  const read = ['Mere Students aur Fees ka data analyze karo, kuch modify mat karna', 'overdue fees dikhao', 'میرا ڈیٹا دکھاؤ']
  for (const m of read) it(`read-only: "${m}"`, () => expect(g(m).mutating).toBe(false))
  const act = ['students mein parent phone ka field add kar do', 'fees module bana do', 'fee paid hone par automation bana do', 'طلباء کا ماڈیول بنائیں']
  for (const m of act) it(`action: "${m}"`, () => expect(g(m).mutating).toBe(true))
  const talk = ['Students ke liye Parent Phone acha rahega?', 'kya fees automation useful hogi?', 'automation kya hoti hai', 'آٹومیشن کیا ہوتی ہے؟']
  for (const m of talk) it(`conversation: "${m}"`, () => expect(g(m).mutating).toBe(false))
})

describe('ambiguity and follow-ups', () => {
  it('a bare CRM phrase asks one short question instead of guessing', () => {
    for (const m of ['fees automation', 'parent phone']) { const r = g(m); expect(r.mutating).toBe(false) }
    const r = g('fees automation'); expect(r.kind).toBe('ambiguous'); expect(r.clarify).toMatch(/\?$/)
  })
  it('yes/no answers belong to the pending proposal', () => { expect(g('haan kar do').route).toBe('followup'); expect(g('yes').route).toBe('followup') })
})

describe('report and summary requests are reads, even with "generate / create / make"', () => {
  for (const m of ["Generate a professional report of my academy's performance.", 'Create a summary of my students', 'Make a report on fees', 'fees ki report banao', 'Prepare an overview of my sales']) it(`"${m}"`, () => { const r = g(m); expect(r.mutating).toBe(false); expect(r.route).toBe('read') })
  it('but building a report module or dashboard still builds', () => { expect(g('Create a Fees report module').mutating).toBe(true); expect(g('Create a sales report dashboard').mutating).toBe(true) })
})
