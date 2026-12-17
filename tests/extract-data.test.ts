import { beforeEach, describe, expect, it } from 'vitest'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { GenerateWire } from '#/genius/ai/wire'
import { buildPrompt, responseSchema } from '#/genius/ai/ai-core'
import { parseEnvelope } from '#/genius/ai/generate'
import { extractedToText, extractWithModel, looksStructured } from '#/genius/service/extractData'
import { confirmBulkDraft, decideField } from '#/genius/service/bulkDraft'
import type { Transport } from '#/genius/ai/wire'
import { field, mod, putModules } from './engine-fixtures'
import { resetWorld, WS } from './helpers'

const PROSE = `Yar mujhe apne system mein yeh 12 naye employees unke departments ke hisab se add karne hain, zara inki entry kar do:
Ali Raza aur Zainab Fatima ko Engineering department mein dal do. Ali ne 15 Jan 2025 ko join kiya tha aur Zainab ne 22 June 2025 ko. Phir Sara Khan aur Hira Siddiqui ko Marketing mein add karo, Sara ki date 20 Feb 2025 hai aur Hira ki 1 Oct 2025.
Jab sab add ho jayein to mujhe bata dena ke kis department mein kitne employees hain.`

const employees = () => mod('mod_emp', 'Employees', [field('full_name', 'shortText', { required: true })], { titleFieldId: 'full_name' })
const departments = () => mod('mod_dep', 'Departments', [field('department_name', 'shortText', { required: true }), field('description', 'longText')], { titleFieldId: 'department_name' })

const modelAnswer = {
  status: 'ok',
  summary: 'Four employees with departments and joining dates.',
  assumptions: ['Read the text as Employees records, not Departments.'],
  extract: {
    module: 'Employees',
    records: [
      { values: [{ field: 'Full Name', value: 'Ali Raza' }, { field: 'Department', value: 'Engineering' }, { field: 'Joining Date', value: '2025-01-15' }] },
      { values: [{ field: 'Full Name', value: 'Zainab Fatima' }, { field: 'Department', value: 'Engineering' }, { field: 'Joining Date', value: '2025-06-22' }] },
      { values: [{ field: 'Full Name', value: 'Sara Khan' }, { field: 'Department', value: 'Marketing' }, { field: 'Joining Date', value: '2025-02-20' }] },
      { values: [{ field: 'Full Name', value: 'Hira Siddiqui' }, { field: 'Department', value: 'Marketing' }, { field: 'Joining Date', value: '2025-10-01' }] },
    ],
    ignored: ['Jab sab add ho jayein to mujhe bata dena ke kis department mein kitne employees hain.'],
  },
}
const answering = (body: unknown): { t: Transport; seen: GenerateWire[] } => {
  const seen: GenerateWire[] = []
  const t: Transport = async (w) => { seen.push(w); return { ok: true, envelope: body as never, provider: 'gemini', calls: 1, usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 }, latencyMs: 1 } as never }
  return { t, seen }
}

beforeEach(() => {
  resetWorld()
  putModules(employees(), departments())
  useRecordStore.getState().setAll([])
})

describe('the extract request kind', () => {
  it('is accepted by the wire contract and has a strict response schema and prompt', () => {
    const w = { workspaceId: WS, correlationId: 'corr_1234', operation: 'modify', kind: 'extract', mode: 'generate', tier: 'strong', variable: { request: 'x' } }
    expect(GenerateWire.safeParse(w).success).toBe(true)
    const p = buildPrompt('extract', 'generate', { request: 'Ali ne join kiya' })
    expect(p.system).toMatch(/data-entry step/)
    expect(p.system).toMatch(/Roman Urdu/)
    expect(JSON.stringify(responseSchema('extract'))).toContain('records')
  })
  it('parses a good answer and refuses one without records', () => {
    expect(parseEnvelope('extract', modelAnswer).extract).toBeTruthy()
    expect(() => parseEnvelope('extract', { status: 'ok' })).toThrow()
    expect(parseEnvelope('extract', { status: 'cannot_answer', summary: 'no records' }).status).toBe('cannot_answer')
  })
})

describe('prose is read by the AI, rows and lists by rules', () => {
  it('knows which is which', () => {
    expect(looksStructured(PROSE)).toBe(false)
    expect(looksStructured('Ali Raza | Email: ali@x.com | Department: Sales\nSara | Email: sara@x.com')).toBe(true)
    expect(looksStructured('Name: Ali, Email: ali@x.com\nName: Sara, Email: sara@x.com')).toBe(true)
  })
})

describe('Roman Urdu prose becomes reviewable records', () => {
  it('sends the module list and the text, never the records, and turns the answer into a draft for the right module', async () => {
    const { t, seen } = answering(modelAnswer)
    const mods = useModuleStore.getState().modules
    const out = await extractWithModel({ workspaceId: WS, correlationId: 'corr_abcd', modules: mods, target: mods.find((m) => m.id === 'mod_dep')!, request: `/Departments ${PROSE}`, data: PROSE, transport: t })
    expect(seen[0].kind).toBe('extract')
    expect(JSON.stringify(seen[0].variable.context)).toContain('Employees')
    expect(seen[0].variable.request).toContain('Zainab')
    expect(out.kind).toBe('draft')
    if (out.kind !== 'draft') return
    // the person named /Departments but the data is employees: the draft is for Employees and says why
    expect(out.draft.moduleId).toBe('mod_emp')
    expect(out.draft.notes.join(' ')).toMatch(/reads like Employees/)
    expect(out.draft.rows.map((r) => r.full_name)).toEqual(['Ali Raza', 'Zainab Fatima', 'Sara Khan', 'Hira Siddiqui'])
    expect(out.draft.newFields.map((f) => [f.label, f.type])).toEqual([['Department', 'shortText'], ['Joining Date', 'date']])
    expect(out.draft.notes.join(' ')).toMatch(/instruction, not data/)
  })
  it('saves each value in its own field once the new fields are approved, and the instruction line is not a record', async () => {
    const { t } = answering(modelAnswer)
    const mods = useModuleStore.getState().modules
    const out = await extractWithModel({ workspaceId: WS, correlationId: 'corr_abcd', modules: mods, target: mods[1], request: PROSE, data: PROSE, transport: t })
    if (out.kind !== 'draft') throw new Error('no draft')
    let d = out.draft
    for (const f of d.newFields) d = decideField(d, f.key, 'create')
    const r = confirmBulkDraft(d, { approvedPlanHash: d.planHash })
    expect(r.ok).toBe(true)
    const m = useModuleStore.getState().modules.find((x) => x.id === 'mod_emp')!
    const id = (l: string) => m.fields.find((f) => f.label === l)!.id
    const recs = useRecordStore.getState().records.filter((x) => x.moduleId === 'mod_emp')
    expect(recs).toHaveLength(4)
    expect(recs.map((x) => x.data[id('Department')])).toEqual(['Engineering', 'Engineering', 'Marketing', 'Marketing'])
    expect(recs.map((x) => x.data[id('Joining Date')])).toEqual(['2025-01-15', '2025-06-22', '2025-02-20', '2025-10-01'])
  })
  it('reports a model with no records, and an unreachable model, without inventing anything', async () => {
    const mods = useModuleStore.getState().modules
    const none = await extractWithModel({ workspaceId: WS, correlationId: 'corr_abcd', modules: mods, target: mods[0], request: 'x', data: 'hello there', transport: answering({ status: 'cannot_answer', summary: 'There are no records in that text.' }).t })
    expect(none).toMatchObject({ kind: 'none', message: 'There are no records in that text.' })
    const down = await extractWithModel({ workspaceId: WS, correlationId: 'corr_abcd', modules: mods, target: mods[0], request: 'x', data: PROSE, transport: async () => ({ ok: false, code: 'unavailable', message: 'down', retryable: true }) as never })
    expect(down).toMatchObject({ kind: 'unavailable' })
  })
  it('turns records into labelled lines without letting a value break the format', () => {
    expect(extractedToText({ module: 'Employees', ignored: [], records: [{ values: [{ field: 'Full Name', value: 'Ali | Raza' }, { field: 'Note:', value: 'a\nb' }] }] })).toBe('Full Name: Ali / Raza | Note : a/b')
  })
})
