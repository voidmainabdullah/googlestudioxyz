import { describe, expect, it } from 'vitest'
import { parseIntent } from '#/genius/ai/intent-parser'
import { classifyRequest } from '#/genius/ai/request-classifier'
import { detectLanguage, toCanonical } from '#/genius/ai/multilingual'

const ctx = { hasModules: true, hasVersions: true }
const intent = (s: string) => parseIntent(s, ctx).intent

describe('language detection and canonical rewriting', () => {
  it('leaves English untouched', () => {
    const s = 'Add a phone field to Contacts and remove the old status'
    expect(detectLanguage(s)).toBe('en')
    expect(toCanonical(s)).toBe(s)
  })
  it('detects Roman Urdu, Hinglish and Urdu script', () => {
    expect(detectLanguage('contacts module mein phone field add karo aur purana status hata do')).toBe('roman_urdu')
    expect(detectLanguage('mujhe ek naya dashboard chahiye jaldi kijiye')).toBe('hinglish')
    expect(detectLanguage('کلائنٹ ماڈیول میں فیلڈ شامل کریں')).toBe('urdu')
  })
  it('rewrites instruction words into English', () => {
    expect(toCanonical('phone field add karo')).toContain('add')
    expect(toCanonical('purana status hata do')).toContain('delete')
    expect(toCanonical('kitne clients hain?')).toContain('how many')
    expect(toCanonical('کلائنٹ ماڈیول میں فیلڈ شامل کریں')).toBe('client module میں field add')
  })
})

describe('intent in other languages matches the English intent', () => {
  const same: [string, string][] = [
    ['Contacts module mein phone field add karo', 'Add a phone field to the Contacts module'],
    ['purani status field hata do', 'delete the old status field'],
    ['kitne clients hain?', 'how many clients are there?'],
    ['invoice ki calculation theek karo', 'fix the invoice calculation'],
    ['pichla version wapas karo', 'undo the previous version'],
  ]
  for (const [other, en] of same) it(`${other}`, () => expect(intent(other)).toBe(intent(en)))
  it('Roman Urdu removal is destructive, a question is read-only', () => {
    const r = parseIntent('leads module ki status field hata do', ctx)
    expect(r.intent).toBe('delete_or_deactivate')
    expect(r.destructive).toBe(true)
    const q = parseIntent('kitne leads active hain?', ctx)
    expect(q.readOnly).toBe(true)
    expect(q.destructive).toBe(false)
  })
})

describe('operation classes and families (multi-part requests)', () => {
  it('splits one instruction into ordered clauses and finds every class and family', () => {
    const c = classifyRequest('Find Ahmed contact, schedule a meeting with him, send a WhatsApp confirmation and add a note to his history')
    expect(c.multi).toBe(true)
    expect(c.steps.length).toBeGreaterThanOrEqual(3)
    expect(c.families).toEqual(expect.arrayContaining(['records', 'meetings', 'communications', 'activities']))
    expect(c.classes).toEqual(expect.arrayContaining(['READ', 'EXECUTE']))
    expect(c.readOnly).toBe(false)
    expect(c.externalEffect).toBe(true)
  })
  it('a read-only question has no side effects', () => {
    const c = classifyRequest('how many open deals do we have?')
    expect(c.readOnly).toBe(true)
    expect(c.externalEffect).toBe(false)
    expect(c.classes).toContain('QUERY')
  })
  it('classifies building, relating, automating and deleting', () => {
    expect(classifyRequest('create a CRM for a gym').classes).toContain('CREATE')
    expect(classifyRequest('link invoices to clients').classes).toContain('RELATE')
    expect(classifyRequest('whenever a deal is won notify the owner').classes).toContain('AUTOMATE')
    const d = classifyRequest('remove the budget field')
    expect(d.classes).toContain('DELETE')
    expect(d.destructive).toBe(true)
  })
  it('Roman Urdu multi-part request keeps every part', () => {
    const c = classifyRequest('leads ka dashboard banao aur har hafte reminder bhej do')
    expect(c.language).not.toBe('en')
    expect(c.families).toEqual(expect.arrayContaining(['dashboards', 'activities']))
    expect(c.multi).toBe(true)
  })
  it('is deterministic', () => {
    const s = 'add a field and build a dashboard, then email the team'
    expect(classifyRequest(s)).toEqual(classifyRequest(s))
  })
})
