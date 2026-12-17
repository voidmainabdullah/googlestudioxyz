import { describe, expect, it } from 'vitest'
import { converse } from '#/genius/ai/converse'

const empty = { modules: [] as string[] }
const crm = { modules: ['Employees', 'Clients', 'Projects'], workflows: ['Notify'], dashboards: ['Overview'] }

describe('simple and unrelated messages get a simple answer, never a build', () => {
  it('greets and thanks in English, Roman Urdu and Urdu', () => {
    for (const t of ['hi', 'Hello!', 'salam', 'Assalamualaikum', 'hey there']) expect(converse(t, empty)).toMatch(/Hi!/)
    for (const t of ['thanks', 'shukriya', 'ok', 'theek hai']) expect(converse(t, crm)).toMatch(/welcome/i)
    expect(converse('kya haal hai', crm)).toBeTruthy()
  })
  it('an empty space invites a build, a built one names its modules', () => {
    expect(converse('hello', empty)).toMatch(/no CRM yet/)
    expect(converse('hello', crm)).toContain('Employees')
  })
  it('says what it can do and what the project has', () => {
    expect(converse('what can you do?', crm)).toMatch(/plain words/)
    expect(converse('help', empty)).toMatch(/plain words/)
    expect(converse('what modules do I have', crm)).toBe('This project has 3 modules: Employees, Clients, Projects. 1 workflow. 1 dashboard.')
    expect(converse('which modules', empty)).toMatch(/no modules yet/)
  })
  it('a question that has nothing to do with the CRM is answered plainly, not turned into a build', () => {
    expect(converse('what is the capital of France?', empty)).toMatch(/outside what I can help with/)
    expect(converse('write me a poem about the sea', crm)).toMatch(/outside what I can help with/)
  })
  it('real CRM requests pass through untouched', () => {
    for (const t of ['create a CRM for my software agency', 'add a budget field to Projects', 'how many clients are active?', 'add employee Abdullah', 'show me the invoices', 'Clients kitne hain?'])
      expect(converse(t, crm), t).toBeNull()
  })
  it('a question that names something in the project is a CRM question', () => {
    expect(converse('what is the status of Projects?', crm)).toBeNull()
  })
})
