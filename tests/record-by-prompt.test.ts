import { beforeEach, describe, expect, it } from 'vitest'
import { useRecordStore } from '#/stores/recordStore'
import { confirmRecordDraft, draftRecord, type RecordDraft } from '#/genius/service/recordDraft'
import { cancelRecord, confirmRecord, sendToStudio, useStudioStore } from '#/stores/studioStore'
import { useSettingsStore } from '#/stores/settingsStore'
import { field, mod, putModules } from './engine-fixtures'
import { resetWorld, WS } from './helpers'

const employees = () => mod('mod_emp', 'Employees', [field('full_name', 'shortText', { required: true }), field('email', 'email'), field('phone', 'phone'), field('department', 'shortText')], { titleFieldId: 'full_name' })
const clients = () => mod('mod_cli', 'Clients', [field('client_name', 'shortText', { required: true }), field('email', 'email')], { titleFieldId: 'client_name' })
const draftOf = (text: string): RecordDraft => {
  const r = draftRecord(WS, text)
  if (r?.kind !== 'draft') throw new Error(`no draft for "${text}": ${JSON.stringify(r)}`)
  return r.draft
}
const count = (moduleId: string) => useRecordStore.getState().records.filter((r) => r.moduleId === moduleId).length

beforeEach(() => {
  resetWorld()
  putModules(employees(), clients())
  useRecordStore.getState().setAll([])
  useStudioStore.getState().reset(WS)
})

describe('a record written from plain words', () => {
  it('"add employe abdullah in data" (a typo, no field names) drafts Employees → Full name = Abdullah', () => {
    const d = draftOf('add employe abdullah in data')
    expect(d.moduleId).toBe('mod_emp')
    expect(d.values).toEqual({ full_name: 'Abdullah' })
    expect(d.problems).toEqual([])
    expect(count('mod_emp')).toBe(0) // a draft writes nothing
  })
  it('understands Roman Urdu and picks up an email and a phone number by their type', () => {
    const d = draftOf('employee ahmed khan add karo email ahmed@example.com phone +92 300 1234567')
    expect(d.values).toMatchObject({ full_name: 'Ahmed Khan', email: 'ahmed@example.com' })
    expect(String(d.values.phone)).toContain('300')
  })
  it('does not hijack a request about structure', () => {
    for (const t of ['add a field to employees', 'create a dashboard for clients', 'add employees module', 'add a workflow']) expect(draftRecord(WS, t)).toBeNull()
  })
  it('ignores text that names no module', () => expect(draftRecord(WS, 'add sandwich ahmed')).toBeNull())
  it('reports a missing required field instead of writing, and Confirm refuses', () => {
    putModules(employees(), mod('mod_deal', 'Deals', [field('deal_name', 'shortText', { required: true }), field('amount', 'number', { required: true })], { titleFieldId: 'deal_name' }))
    const d = draftOf('add deal Big Contract')
    expect(d.problems.join(' ')).toMatch(/amount/i)
    const r = confirmRecordDraft(d, { approvedPlanHash: d.planHash })
    expect(r.ok).toBe(false)
    expect(count('mod_deal')).toBe(0)
  })
  it('asks which module when two fit equally', () => {
    putModules(mod('a', 'Lead Notes', [field('t', 'shortText')]), mod('b', 'Lead Notes', [field('t', 'shortText')]))
    expect(draftRecord(WS, 'add lead note call back')?.kind).toBe('ambiguous')
  })
})

describe('Confirm writes exactly the approved draft, then reads it back', () => {
  it('needs the hash of this draft: missing, wrong or stale hashes write nothing', () => {
    const d = draftOf('add employee Abdullah')
    for (const bad of [undefined, '', 'abc', 'f'.repeat(64)]) expect(confirmRecordDraft(d, { approvedPlanHash: bad as never }).ok).toBe(false)
    const tampered = { ...d, values: { full_name: 'Someone Else' } }
    expect(confirmRecordDraft(tampered, { approvedPlanHash: d.planHash }).ok).toBe(false)
    expect(count('mod_emp')).toBe(0)
  })
  it('another user cannot reuse the approval', () => {
    const d = draftOf('add employee Abdullah')
    const before = useSettingsStore.getState().settings.currentUserId
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, currentUserId: 'someone_else' } }))
    try {
      expect(confirmRecordDraft(d, { approvedPlanHash: d.planHash }).ok).toBe(false)
      expect(count('mod_emp')).toBe(0)
    } finally {
      useSettingsStore.setState((s) => ({ settings: { ...s.settings, currentUserId: before } }))
    }
  })
  it('writes the record, verifies it from the store, and refuses a second confirm', () => {
    const d = draftOf('add employee Abdullah')
    const r = confirmRecordDraft(d, { approvedPlanHash: d.planHash })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.verification).toMatchObject({ status: 'SUCCESS', checked: 1, verified: 1 })
    expect(useRecordStore.getState().records.find((x) => x.id === r.record.id)?.data.full_name).toBe('Abdullah')
    expect(confirmRecordDraft({ ...d, status: 'saved' }, { approvedPlanHash: d.planHash }).ok).toBe(false)
    expect(count('mod_emp')).toBe(1)
  })
})

describe('through the Studio chat (the real store flow)', () => {
  it('drafts without writing, then Confirm saves; Cancel saves nothing', async () => {
    await sendToStudio(WS, 'add employe abdullah in data')
    let s = useStudioStore.getState().sessions[WS]
    expect(s.recordDraft?.values).toEqual({ full_name: 'Abdullah' })
    expect(s.running).toBe(false)
    expect(count('mod_emp')).toBe(0)
    expect(confirmRecord(WS)).toBe(true)
    expect(count('mod_emp')).toBe(1)
    expect(useStudioStore.getState().sessions[WS].chat.at(-1)).toMatchObject({ kind: 'assistant', text: expect.stringContaining('match') })

    await sendToStudio(WS, 'add employee Zara')
    cancelRecord(WS)
    s = useStudioStore.getState().sessions[WS]
    expect(s.recordDraft).toBeNull()
    expect(count('mod_emp')).toBe(1)
  })
  it('a role without createRecords gets the reason and nothing is written', async () => {
    resetWorld({ roleId: 'role_viewer' })
    putModules(employees())
    await sendToStudio(WS, 'add employee Abdullah')
    const d = useStudioStore.getState().sessions[WS].recordDraft!
    expect(d.permission.allowed).toBe(false)
    expect(confirmRecord(WS)).toBe(false)
    expect(count('mod_emp')).toBe(0)
  })
})
