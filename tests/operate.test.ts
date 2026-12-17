import { beforeEach, describe, expect, it } from 'vitest'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import type { Transport } from '#/genius/ai/wire'
import { buildDigest, operateWithModel, runPlan, type OperatePlan, type OperateOutcome } from '#/genius/service/operate'
import { sendToStudio, confirmOperate, cancelOperate, useStudioStore } from '#/stores/studioStore'
import { buildPrompt, responseSchema } from '#/genius/ai/ai-core'
import { parseEnvelope } from '#/genius/ai/generate'
import { field, mod, putModules, rec } from './engine-fixtures'
import { resetWorld, WS } from './helpers'

const departments = () => mod('mod_dep', 'Departments', [field('department_name', 'shortText', { required: true }), field('description', 'longText'), field('head_email', 'email')], { titleFieldId: 'department_name' })
const seed = () => useRecordStore.getState().setAll([
  rec('mod_dep', 'rec_drag', { department_name: 'Dragside', head_email: 'head@dragside.com' }),
  rec('mod_dep', 'rec_eng', { department_name: 'Engineering' }),
])
const answering = (operate: unknown, status = 'ok', extra: Record<string, unknown> = {}): { t: Transport; seen: unknown[] } => {
  const seen: unknown[] = []
  const t: Transport = async (w) => { seen.push(w); return { ok: true, envelope: { status, summary: 'Plan', assumptions: [], operate, ...extra } as never, provider: 'gemini', calls: 1, usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 }, latencyMs: 1 } as never }
  return { t, seen }
}
const base = { module: '', records: [], recordIds: [], set: [], to: '', subject: '', body: '' }
const ask = (instruction: string, t: Transport): Promise<OperateOutcome> => {
  const mods = useModuleStore.getState().modules
  return operateWithModel({ workspaceId: WS, correlationId: 'corr_abcd', modules: mods, target: mods[0], request: `${instruction} /Departments`, instruction, transport: t })
}
const plan = async (instruction: string, operate: unknown): Promise<OperatePlan> => {
  const o = await ask(instruction, answering(operate).t)
  if (o.kind !== 'plan') throw new Error(`expected a plan, got ${o.kind}`)
  return o.plan
}
const send = { sendEmail: async () => ({ id: 'em_1' }) }
const named = (id: string) => useRecordStore.getState().records.find((r) => r.id === id)!

beforeEach(() => {
  resetWorld()
  putModules(departments())
  seed()
  useStudioStore.getState().reset(WS)
})

describe('the operate request kind', () => {
  it('has a strict schema and a prompt that forbids invented aliases and addresses', () => {
    const p = buildPrompt('operate', 'generate', { request: 'delete dragside' })
    expect(p.system).toMatch(/Never invent an alias/)
    expect(p.system).toMatch(/Never invent an address/)
    expect(JSON.stringify(responseSchema('operate'))).toContain('recordIds')
    expect(parseEnvelope('operate', { status: 'ok', operate: { operations: [], ignored: [] } }).operate).toBeTruthy()
    expect(() => parseEnvelope('operate', { status: 'ok' })).toThrow()
  })
  it('shows the model aliases and titles, never real record ids', async () => {
    const { t, seen } = answering({ operations: [], ignored: [] })
    await ask('delete dragside', t)
    const wire = JSON.stringify(seen[0])
    expect(wire).toContain('Dragside')
    expect(wire).toContain('"r1"')
    expect(wire).not.toContain('rec_drag')
  })
  it('buildDigest maps aliases back to the real records', () => {
    const m = useModuleStore.getState().modules[0]
    const d = buildDigest([m], useRecordStore.getState().records, m, 'x')
    expect(d.alias.get('r1')?.id).toBe('rec_drag')
  })
})

describe('change, replace, rename, delete', () => {
  it('"add description in dragside": an update with before and after, applied only on confirm and read back', async () => {
    const p = await plan('add description in dragside that they are very good', { operations: [{ ...base, type: 'update', module: 'Departments', recordIds: ['r1'], set: [{ field: 'Description', value: 'They are very good.' }] }], ignored: [] })
    expect(p.steps[0]).toMatchObject({ kind: 'update', targets: [{ title: 'Dragside', changes: [{ label: 'description', before: '(empty)', after: 'They are very good.' }] }] })
    expect(named('rec_drag').data.description).toBeUndefined()
    const r = await runPlan(p, { approvedPlanHash: p.planHash }, send)
    expect(r).toMatchObject({ ok: true, status: 'SUCCESS' })
    expect(named('rec_drag').data.description).toBe('They are very good.')
    expect(useRecordStore.getState().records).toHaveLength(2) // nothing new was created
  })
  it('"rename dragside to whop" changes the title, not a new record', async () => {
    const p = await plan('rename dragside with whop', { operations: [{ ...base, type: 'update', module: 'Departments', recordIds: ['r1'], set: [{ field: 'Department Name', value: 'Whop' }] }], ignored: [] })
    await runPlan(p, { approvedPlanHash: p.planHash }, send)
    expect(named('rec_drag').data.department_name).toBe('Whop')
  })
  it('delete moves to the trash, is verified, and can be restored', async () => {
    const p = await plan('delete record of dragside', { operations: [{ ...base, type: 'delete', module: 'Departments', recordIds: ['r1'] }], ignored: [] })
    expect(useRecordStore.getState().records.find((r) => r.id === 'rec_drag')?.deletedAt).toBeUndefined()
    const r = await runPlan(p, { approvedPlanHash: p.planHash }, send)
    expect(r).toMatchObject({ ok: true, status: 'SUCCESS' })
    expect(named('rec_drag').deletedAt).toBeTruthy()
    useRecordStore.getState().restore(['rec_drag'])
    expect(named('rec_drag').deletedAt).toBeUndefined()
    expect(named('rec_eng').deletedAt).toBeUndefined()
  })
  it('an alias the model invented, or one from another module, touches nothing', async () => {
    const p = await plan('delete everything', { operations: [{ ...base, type: 'delete', module: 'Departments', recordIds: ['r99', 'rec_drag'] }], ignored: [] })
    expect(p.problems.length).toBeGreaterThan(0)
    expect(p.steps).toHaveLength(0)
    const r = await runPlan(p, { approvedPlanHash: p.planHash }, send)
    expect(r.ok).toBe(false)
    expect(named('rec_drag').deletedAt).toBeUndefined()
  })
  it('a value with no field is left out with a note, not created; an invalid value blocks the plan', async () => {
    const p = await plan('x', { operations: [{ ...base, type: 'update', module: 'Departments', recordIds: ['r1'], set: [{ field: 'Description', value: 'ok' }, { field: 'Budget Code', value: '7' }] }], ignored: [] })
    expect(p.notes.join(' ')).toMatch(/no field for Budget Code/)
    expect(useModuleStore.getState().modules[0].fields.some((f) => f.label === 'Budget Code')).toBe(false)
    const bad = await plan('x', { operations: [{ ...base, type: 'update', module: 'Departments', recordIds: ['r1'], set: [{ field: 'Head Email', value: 'not-an-email' }] }], ignored: [] })
    expect(bad.problems.join(' ')).toMatch(/Head Email|email/i)
  })
})

describe('approval, permission, partial failure', () => {
  it('wrong, missing and stale hashes do nothing; another plan hash cannot approve this one', async () => {
    const p = await plan('delete dragside', { operations: [{ ...base, type: 'delete', module: 'Departments', recordIds: ['r1'] }], ignored: [] })
    const other = await plan('delete engineering', { operations: [{ ...base, type: 'delete', module: 'Departments', recordIds: ['r2'] }], ignored: [] })
    for (const bad of [undefined, '', 'abc', 'f'.repeat(64), other.planHash]) expect((await runPlan(p, { approvedPlanHash: bad as never }, send)).ok).toBe(false)
    expect(named('rec_drag').deletedAt).toBeUndefined()
    const tampered = { ...p, steps: other.steps }
    expect((await runPlan(tampered, { approvedPlanHash: p.planHash }, send)).ok).toBe(false)
    expect(named('rec_eng').deletedAt).toBeUndefined()
  })
  it('a role that may not delete gets the reason and nothing happens', async () => {
    resetWorld({ roleId: 'role_viewer' })
    putModules(departments())
    seed()
    const p = await plan('delete dragside', { operations: [{ ...base, type: 'delete', module: 'Departments', recordIds: ['r1'] }], ignored: [] })
    expect(p.permission.allowed).toBe(false)
    expect((await runPlan(p, { approvedPlanHash: p.planHash }, send)).ok).toBe(false)
    expect(named('rec_drag').deletedAt).toBeUndefined()
  })
  it('a failed email is reported as failed while the record changes that did happen stay reported as done (PARTIAL_SUCCESS)', async () => {
    const p = await plan('rename and tell them', { operations: [
      { ...base, type: 'update', module: 'Departments', recordIds: ['r1'], set: [{ field: 'Department Name', value: 'Whop' }] },
      { ...base, type: 'email', to: 'head@dragside.com', subject: 'Renamed', body: 'Your department is now Whop.' },
    ], ignored: [] })
    const r = await runPlan(p, { approvedPlanHash: p.planHash }, { sendEmail: async () => { throw new Error('domain is not verified') } })
    expect(r).toMatchObject({ ok: true, status: 'PARTIAL_SUCCESS' })
    if (r.ok) expect(r.results.map((x) => [x.kind, x.ok])).toEqual([['update', true], ['email', false]])
    expect(named('rec_drag').data.department_name).toBe('Whop')
  })
})

describe('email', () => {
  it('shows the exact email, sends it only on confirm, and validates the address', async () => {
    const p = await plan('send email', { operations: [{ ...base, type: 'email', to: 'Abdullahx.ext@gmail.com', subject: 'You are selected', body: 'Congratulations, you have been selected.' }], ignored: [] })
    expect(p.steps[0]).toMatchObject({ kind: 'email', to: 'abdullahx.ext@gmail.com', subject: 'You are selected' })
    const sent: unknown[] = []
    const r = await runPlan(p, { approvedPlanHash: p.planHash }, { sendEmail: async (m) => { sent.push(m); return { id: 'em_9' } } })
    expect(r).toMatchObject({ ok: true, status: 'SUCCESS' })
    expect(sent).toEqual([{ to: 'abdullahx.ext@gmail.com', subject: 'You are selected', text: 'Congratulations, you have been selected.' }])
    const bad = await plan('send email', { operations: [{ ...base, type: 'email', to: 'nobody', subject: 's', body: 'b' }], ignored: [] })
    expect(bad.problems.join(' ')).toMatch(/not valid/)
    expect(bad.steps).toHaveLength(0)
  })
})

describe('what the model returns is routed correctly', () => {
  it('only "add" operations go back to the data flow (which asks before creating fields)', async () => {
    const o = await ask('add ali', answering({ operations: [{ ...base, type: 'add', module: 'Departments', records: [{ values: [{ field: 'Department Name', value: 'Sales' }] }] }], ignored: [] }).t)
    expect(o).toMatchObject({ kind: 'add_only', text: 'Department Name: Sales' })
  })
  it('a clarification question, no operations and an unreachable model are all reported, never guessed', async () => {
    expect(await ask('delete the old one', answering(undefined, 'needs_clarification', { questions: [{ id: 'q', question: 'Which one: Dragside or Engineering?', why: 'two match', options: [] }] }).t)).toMatchObject({ kind: 'ask', question: 'Which one: Dragside or Engineering?' })
    expect(await ask('hello', answering(undefined, 'cannot_answer', { summary: 'No operation found.' }).t)).toMatchObject({ kind: 'none' })
    expect(await ask('x', (async () => ({ ok: false, code: 'unavailable', message: 'down', retryable: true })) as never)).toMatchObject({ kind: 'unavailable' })
  })
})

describe('cancel saves nothing', () => {
  it('Cancel clears the plan and leaves the records alone', () => {
    useStudioStore.getState().patch(WS, { operatePlan: { id: 'op_1', workspaceId: WS, request: 'x', summary: 's', steps: [], notes: [], problems: [], permission: { allowed: true }, status: 'draft', planHash: 'x', createdAt: '' } })
    cancelOperate(WS)
    expect(useStudioStore.getState().sessions[WS].operatePlan).toBeNull()
    expect(useRecordStore.getState().records).toHaveLength(2)
    void sendToStudio
    void confirmOperate
  })
})

// ---- email automations, meetings, partial fulfilment ---------------------------------------------------------------------------

import type { AutomationApi, MeetingsApi, RunDeps } from '#/genius/service/operate'

const autoOp = (module: string) => ({ ...base, type: 'email_automation', module, name: 'Lead Welcome Auto-Reply', subject: 'Welcome, {{first_name}}!', body: 'Hi {{first_name}}, thanks for getting in touch. We will reply shortly.' })
const fakeAutomation = (runStatus: 'sent' | 'failed' | 'none', active = true, detail: string | null = null) => {
  const saved: { templates: Record<string, unknown>[]; rules: Record<string, unknown>[] } = { templates: [], rules: [] }
  let ruleId = ''
  const api: AutomationApi = {
    saveTemplate: async (t) => { saved.templates.push(t); return { template: { id: 'tpl_1' } } },
    saveRule: async (r) => { saved.rules.push(r); ruleId = 'rule_1'; return { rule: { id: 'rule_1' } } },
    data: async () => ({ active: { email: active }, runs: runStatus === 'none' ? [] : [{ rule_id: ruleId, recipient: 'Me@Example.com', status: runStatus, detail }] }),
  }
  return { api, saved }
}
const deps = (over: Partial<RunDeps> = {}): RunDeps => ({ sendEmail: async () => ({ id: 'e1' }), authEmail: () => 'me@example.com', sleep: async () => undefined, ...over })

describe('email automation: module → template → automation → live test → verification', () => {
  it('creates the missing module, saves template and rule, tests with the signed-in email and reports All clear', async () => {
    const p = await plan('make a lead welcome email automation', { operations: [autoOp('Leads')], ignored: [], unsupported: [] })
    expect(p.steps[0]).toMatchObject({ kind: 'email_automation', moduleName: 'Leads', createModule: true })
    const { api, saved } = fakeAutomation('sent')
    const r = await runPlan(p, { approvedPlanHash: p.planHash }, deps({ automation: api }))
    expect(r).toMatchObject({ ok: true, status: 'SUCCESS' })
    if (r.ok) expect(r.results[0].detail).toMatch(/All clear!.*check your inbox \(me@example\.com\)/)
    const m = useModuleStore.getState().modules.find((x) => x.name === 'Leads')!
    expect(m.fields.map((f) => f.type)).toEqual(expect.arrayContaining(['shortText', 'email', 'dropdown']))
    const emailId = m.fields.find((f) => f.type === 'email')!.id
    expect(saved.templates[0]).toMatchObject({ channel: 'email', moduleRef: m.id, subject: 'Welcome, {{first_name}}!' })
    expect(saved.rules[0]).toMatchObject({ trigger: 'record.created', moduleRef: m.id, templateId: 'tpl_1', recipientField: emailId, enabled: true })
    const test = useRecordStore.getState().records.find((x) => x.moduleId === m.id)
    expect(test?.data[emailId]).toBe('me@example.com')
  })
  it('an existing module without an email field gets one; one with it is left alone', async () => {
    putModules(departments(), mod('mod_notes', 'Notes', [field('title', 'shortText')], { titleFieldId: 'title' }))
    const p = await plan('auto reply', { operations: [autoOp('Notes')], ignored: [], unsupported: [] })
    expect(p.steps[0]).toMatchObject({ createModule: false, addEmailField: true })
    const { api } = fakeAutomation('sent')
    await runPlan(p, { approvedPlanHash: p.planHash }, deps({ automation: api }))
    expect(useModuleStore.getState().modules.find((m) => m.id === 'mod_notes')!.fields.filter((f) => f.type === 'email')).toHaveLength(1)
    const again = await plan('auto reply', { operations: [autoOp('Notes')], ignored: [], unsupported: [] })
    expect(again.steps[0]).toMatchObject({ addEmailField: false })
    const hasEmail = await plan('auto reply', { operations: [autoOp('Departments')], ignored: [], unsupported: [] })
    expect(hasEmail.steps[0]).toMatchObject({ createModule: false, addEmailField: false })
  })
  it('a failed test is diagnosed (unverified domain), and no provider connected is explained, never called a success', async () => {
    const p1 = await plan('x', { operations: [autoOp('Leads')], ignored: [], unsupported: [] })
    const failed = await runPlan(p1, { approvedPlanHash: p1.planHash }, deps({ automation: fakeAutomation('failed', true, 'The domain dragside.com is not verified').api }))
    expect(failed).toMatchObject({ ok: true, status: 'PARTIAL_SUCCESS' })
    if (failed.ok) expect(failed.results[0].detail).toMatch(/domain is probably not verified/)
    const p2 = await plan('x', { operations: [autoOp('Clients')], ignored: [], unsupported: [] })
    const none = await runPlan(p2, { approvedPlanHash: p2.planHash }, deps({ automation: fakeAutomation('none', false).api }))
    if (none.ok) expect(none.results[0]).toMatchObject({ ok: true, verified: false })
    if (none.ok) expect(none.results[0].detail).toMatch(/No email provider is connected/)
  })
})

describe('meeting links', () => {
  const meetOp = (to: string, provider = '') => ({ ...base, type: 'meeting', to, name: 'Intro call', start: '2099-03-05T15:00', durationMinutes: '45', provider })
  const meetings = (g: boolean, z: boolean): { api: MeetingsApi; created: unknown[] } => {
    const created: unknown[] = []
    return { created, api: { status: async () => ({ google: g, zoom: z }), create: async (m) => { created.push(m); return { joinUrl: `https://meet.example/${m.provider}` } } } }
  }
  it('books the meeting with the attendee and returns the join link, preferring the connected provider', async () => {
    const p = await plan('meeting with ali', { operations: [meetOp('Ali@Example.com')], ignored: [], unsupported: [] })
    expect(p.steps[0]).toMatchObject({ kind: 'meeting', attendee: 'ali@example.com', durationMinutes: 45, provider: '' })
    const m = meetings(false, true)
    const r = await runPlan(p, { approvedPlanHash: p.planHash }, deps({ meetings: m.api }))
    expect(r).toMatchObject({ ok: true, status: 'SUCCESS' })
    expect(m.created[0]).toMatchObject({ provider: 'zoom', participants: [{ email: 'ali@example.com' }], durationMinutes: 45 })
    if (r.ok) expect(r.results[0].detail).toContain('https://meet.example/zoom')
  })
  it('no connected provider: nothing is created and it says what to connect', async () => {
    const p = await plan('meeting', { operations: [meetOp('ali@example.com', 'google_meet')], ignored: [], unsupported: [] })
    const m = meetings(false, false)
    const r = await runPlan(p, { approvedPlanHash: p.planHash }, deps({ meetings: m.api }))
    expect(r).toMatchObject({ ok: true, status: 'FAILURE' })
    expect(m.created).toHaveLength(0)
    if (r.ok) expect(r.results[0].detail).toMatch(/Google Meet is not connected.*Meetings page/)
  })
  it('a meeting with no valid email, or in the past, is not planned', async () => {
    const noMail = await plan('meeting', { operations: [meetOp('')], ignored: [], unsupported: [] })
    expect(noMail.steps).toEqual([])
    expect(noMail.problems.join(' ')).toMatch(/no valid email address/)
    const past = await ask('x', answering({ operations: [{ ...meetOp('a@b.co'), start: '2001-01-01T10:00' }], ignored: [], unsupported: [] }).t)
    expect(past.kind === 'plan' && past.plan.steps).toEqual([])
  })
  it('asking for the missing email is the model’s clarification, and is relayed as a question', async () => {
    const o = await ask('meeting with ahmed tomorrow', answering(undefined, 'needs_clarification', { questions: [{ id: 'q', question: 'What is Ahmed’s email address?', why: 'needed for the invitation', options: [] }] }).t)
    expect(o).toMatchObject({ kind: 'ask', question: 'What is Ahmed’s email address?' })
  })
})

describe('graceful degradation: do what can be done, say what cannot', () => {
  it('keeps the valid steps, lists the unsupported and the invalid ones, and still needs Confirm', async () => {
    const p = await plan('many things', { operations: [
      { ...base, type: 'update', module: 'Departments', recordIds: ['r1'], set: [{ field: 'Description', value: 'Great team' }] },
      { ...base, type: 'update', module: 'Departments', recordIds: ['r2'], set: [{ field: 'Head Email', value: 'not-an-email' }] },
      { ...base, type: 'email', to: 'broken', subject: 's', body: 'b' },
      { ...base, type: 'delete', module: 'Nope', recordIds: ['r1'] },
    ], ignored: [], unsupported: ['a dashboard of departments by headcount'] })
    expect(p.steps.map((s) => s.kind)).toEqual(['update'])
    expect(p.problems.join(' | ')).toMatch(/Not done in this step: a dashboard/)
    expect(p.problems.join(' | ')).toMatch(/not-an-email|valid|email/i)
    expect(p.problems.join(' | ')).toMatch(/no module called “Nope”/)
    const r = await runPlan(p, { approvedPlanHash: p.planHash }, deps())
    expect(r).toMatchObject({ ok: true, status: 'SUCCESS' })
    expect(named('rec_drag').data.description).toBe('Great team')
    expect(named('rec_eng').data.head_email).toBeUndefined()
  })
  it('only when nothing at all can be done is the plan refused, with the reasons', async () => {
    const p = await plan('x', { operations: [{ ...base, type: 'email', to: 'broken', subject: 's', body: 'b' }], ignored: [], unsupported: ['building a dashboard'] })
    expect(p.steps).toEqual([])
    const r = await runPlan(p, { approvedPlanHash: p.planHash }, deps())
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toMatch(/nothing I can do/i)
  })
})
