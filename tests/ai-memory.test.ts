import { beforeEach, describe, expect, it } from 'vitest'
import {
  MEMORY_LIMITS, capEntries, editEntry, emptyUserMemory, indexWorkspace, learnFacts, looksSecret, memoryDigest, pickModules, remember, rememberAll, retrieveMemory,
  type UserMemory,
} from '#/genius/ai/user-memory'
import { learnFromAction, memoryForRequest, normalizeAiMemory, useAiMemoryStore } from '#/genius/state/aiMemoryStore'
import { buildDigest } from '#/genius/service/operate'
import { useRecordStore } from '#/stores/recordStore'
import { useModuleStore } from '#/stores/moduleStore'
import { field, mod, putModules, rec } from './engine-fixtures'
import { resetWorld, WS } from './helpers'

const customers = () => mod('mod_cus', 'Customers', [field('name', 'shortText'), field('email', 'email'), field('city', 'shortText'), field('secret_pw', 'password')], { titleFieldId: 'name' })
const invoices = () => mod('mod_inv', 'Invoices', [field('number', 'shortText'), field('amount', 'currency'), field('status', 'dropdown', { options: [{ id: 'paid', label: 'Paid' }, { id: 'due', label: 'Due' }] })], { titleFieldId: 'number' })
const projects = () => mod('mod_prj', 'Projects', [field('title', 'shortText')], { titleFieldId: 'title' })

const withFacts = (...facts: [Parameters<typeof remember>[1]['kind'], string, string][]): UserMemory =>
  rememberAll(emptyUserMemory(), facts.map(([kind, key, text]) => ({ kind, key, text })))

beforeEach(() => {
  resetWorld()
  useAiMemoryStore.getState().setAll({})
})

describe('remembering: clipped, merged, capped, never secret', () => {
  it('merges an entry of the same kind and key instead of adding a second one', () => {
    let m = remember(emptyUserMemory(), { kind: 'meeting', key: 'provider', text: 'Default meeting provider: Zoom' })
    m = remember(m, { kind: 'meeting', key: 'Provider', text: 'Default meeting provider: Google Meet' })
    expect(m.entries).toHaveLength(1)
    expect(m.entries[0]).toMatchObject({ text: 'Default meeting provider: Google Meet', hits: 2 })
  })

  it('clips long text and refuses anything that looks like a secret', () => {
    const m = remember(emptyUserMemory(), { kind: 'fact', key: 'long', text: 'x '.repeat(500) })
    expect(m.entries[0].text.length).toBeLessThanOrEqual(MEMORY_LIMITS.text)
    for (const s of ['my password is hunter2', 'api key sk_live_abcdefghijklmnop', 'card 4242 4242 4242 4242', 'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0']) {
      expect(looksSecret(s)).toBe(true)
      expect(remember(emptyUserMemory(), { kind: 'fact', key: 'k', text: s }).entries).toHaveLength(0)
    }
    expect(looksSecret('Default meeting provider: Zoom')).toBe(false)
  })

  it('caps the number of entries, keeping pinned and most used ones', () => {
    let m = emptyUserMemory()
    m = remember(m, { kind: 'preference', key: 'mine', text: 'Write short emails', pinned: true })
    for (let i = 0; i < MEMORY_LIMITS.entries + 25; i++) m = remember(m, { kind: 'module', key: `Module ${i}`, text: `Works with the Module ${i} module` })
    expect(m.entries.length).toBe(MEMORY_LIMITS.entries)
    expect(m.entries.some((e) => e.text === 'Write short emails')).toBe(true)
    const used = { ...m.entries[5], hits: 99 }
    const capped = capEntries([...m.entries.map((e) => (e.id === used.id ? used : e)), ...withFacts(['fact', 'a', 'A'], ['fact', 'b', 'B']).entries], MEMORY_LIMITS.entries)
    expect(capped).toHaveLength(MEMORY_LIMITS.entries)
    expect(capped.some((e) => e.id === used.id)).toBe(true)
  })

  it('an edit by the person is pinned and a later learned value does not overwrite it', () => {
    let m = withFacts(['tone', 'email tone', 'Email tone: formal'])
    m = editEntry(m, m.entries[0].id, 'Email tone: warm but brief')
    m = remember(m, { kind: 'tone', key: 'email tone', text: 'Email tone: casual' })
    expect(m.entries).toHaveLength(1)
    expect(m.entries[0]).toMatchObject({ text: 'Email tone: warm but brief', pinned: true })
    expect(editEntry(m, m.entries[0].id, 'password: abc').entries[0].text).toBe('Email tone: warm but brief')
  })
})

describe('retrieval: only what the request is about', () => {
  const index = () => indexWorkspace(emptyUserMemory().index, [customers(), invoices(), projects()], [
    rec('mod_cus', 'c1', { name: 'Ayesha Khan', email: 'ayesha@x.com' }),
    rec('mod_inv', 'i1', { number: 'INV-7', amount: 50 }),
  ])

  it('returns the few matching facts and modules, not everything', () => {
    const mem: UserMemory = { ...withFacts(
      ['meeting', 'provider', 'Default meeting provider: Zoom'],
      ['tone', 'email tone', 'Email tone: friendly'],
      ['contact', 'ayesha@x.com', 'Frequent contact: ayesha@x.com'],
      ['module', 'Projects', 'Works with the Projects module'],
      ['fact', 'fiscal year', 'Fiscal year starts in July'],
    ), index: index() }
    const meet = retrieveMemory(mem, 'schedule a meeting with ayesha tomorrow at 3pm')
    expect(meet.entries.map((e) => e.kind)).toEqual(expect.arrayContaining(['meeting', 'contact']))
    expect(meet.entries.some((e) => e.text.includes('Fiscal'))).toBe(false)
    const inv = retrieveMemory(mem, 'mark invoice INV-7 as paid')
    expect(inv.modules.map((m) => m.name)).toEqual(['Invoices'])
    expect(inv.entries.some((e) => e.kind === 'meeting')).toBe(false)
    expect(retrieveMemory(mem, 'unrelated words only').entries).toHaveLength(0)
  })

  it('matches close spellings and caps how many come back', () => {
    const mem: UserMemory = { ...emptyUserMemory(), index: index() }
    expect(retrieveMemory(mem, 'add two custmers').modules.map((m) => m.name)).toContain('Customers')
    const many = rememberAll(emptyUserMemory(), Array.from({ length: 20 }, (_, i) => ({ kind: 'fact' as const, key: `invoice rule ${i}`, text: `Invoice rule number ${i}` })))
    expect(retrieveMemory(many, 'invoice rule').entries).toHaveLength(MEMORY_LIMITS.pickEntries)
    expect(retrieveMemory(many, 'invoice rule', { maxEntries: 2 }).entries).toHaveLength(2)
  })

  it('the digest is capped in size: recent titles go first, then fields, then whole items', () => {
    const mem: UserMemory = { ...rememberAll(emptyUserMemory(), Array.from({ length: 6 }, (_, i) => ({ kind: 'fact' as const, key: `customer note ${i}`, text: `Customer note ${i} ${'detail '.repeat(18)}` }))), index: index() }
    const r = retrieveMemory(mem, 'customer note ayesha')
    const full = memoryDigest(r, 100_000)!
    expect(full.modules[0].recent).toEqual(['Ayesha Khan'])
    for (const cap of [900, 400, 200]) {
      const d = memoryDigest(r, cap)
      expect(JSON.stringify(d ?? {}).length).toBeLessThanOrEqual(cap)
    }
    expect(memoryDigest({ entries: [], modules: [] })).toBeUndefined()
  })
})

describe('the workspace index', () => {
  it('holds names, labels, counts and a few titles, never record contents or hidden fields', () => {
    const idx = indexWorkspace(emptyUserMemory().index, [customers()], [
      rec('mod_cus', 'c1', { name: 'Ayesha', email: 'ayesha@x.com', secret_pw: 'pw-123' }),
      rec('mod_cus', 'c2', { name: 'Bilal' }),
      rec('mod_cus', 'c3', { name: 'Gone' }, { deletedAt: '2026-01-01' }),
    ])
    expect(idx.modules[0]).toMatchObject({ name: 'Customers', count: 2, fields: ['name', 'email', 'city'] })
    expect(idx.modules[0].recent.length).toBeLessThanOrEqual(MEMORY_LIMITS.recent)
    expect(JSON.stringify(idx)).not.toContain('ayesha@x.com')
    expect(JSON.stringify(idx)).not.toContain('pw-123')
  })

  it('is incremental: unchanged modules are reused and nothing changed returns the same index', () => {
    const recs = [rec('mod_cus', 'c1', { name: 'Ayesha' }), rec('mod_inv', 'i1', { number: 'INV-1' })]
    const a = indexWorkspace(emptyUserMemory().index, [customers(), invoices()], recs)
    expect(indexWorkspace(a, [customers(), invoices()], recs)).toBe(a)
    const b = indexWorkspace(a, [customers(), invoices()], [...recs, rec('mod_inv', 'i2', { number: 'INV-2' }, { updatedAt: '2030-01-01T00:00:00.000Z' })])
    expect(b).not.toBe(a)
    expect(b.modules[0]).toBe(a.modules[0])
    expect(b.modules[1]).toMatchObject({ count: 2, recent: expect.arrayContaining(['INV-2']) })
  })
})

describe('learning from a successful action', () => {
  it('keeps preferences, contacts and the modules used; never values', () => {
    const facts = learnFacts({ request: 'Always use zoom. My timezone is Asia/Karachi. Use a friendly tone for emails. Remember that invoices are due in 15 days', modules: [{ name: 'Invoices' }], emails: [{ to: 'Ali@Example.com' }] })
    const texts = facts.map((f) => f.text)
    expect(texts).toEqual(expect.arrayContaining(['Default meeting provider: Zoom', 'Timezone: Asia/Karachi', 'Email tone: friendly', 'Frequent contact: ali@example.com', 'Works with the Invoices module']))
    expect(texts.some((t) => /invoices are due in 15 days/.test(t))).toBe(true)
    expect(learnFacts({ request: 'send the welcome email', meeting: { provider: 'google_meet', timezone: 'Europe/London' } }).map((f) => f.text)).toEqual(expect.arrayContaining(['Default meeting provider: Google Meet', 'Timezone: Europe/London']))
  })

  it('learns the person’s own spelling of a module name', () => {
    const facts = learnFacts({ request: 'add 3 custmers from lahore', modules: [{ name: 'Customers' }], allModules: [{ name: 'Customers' }, { name: 'Invoices' }] })
    expect(facts.find((f) => f.kind === 'alias')?.text).toBe('“custmer” means the Customers module')
  })

  it('through the store: learned facts are saved per workspace and retrieved for the next request only when relevant', () => {
    putModules(customers(), invoices())
    learnFromAction(WS, { request: 'always use google meet', meeting: { attendee: 'sara@x.com' } })
    learnFromAction('ws_other', { request: 'always use zoom' })
    expect(useAiMemoryStore.getState().of(WS).entries.map((e) => e.text)).toEqual(expect.arrayContaining(['Default meeting provider: Google Meet', 'Frequent contact: sara@x.com']))
    expect(memoryForRequest(WS, 'book a meeting with sara')?.facts).toEqual(expect.arrayContaining(['Default meeting provider: Google Meet']))
    expect(memoryForRequest(WS, 'book a meeting')?.facts).not.toContain('Default meeting provider: Zoom')
    expect(memoryForRequest(WS, 'rename the city field in customers')?.facts ?? []).not.toContain('Default meeting provider: Google Meet')
    useAiMemoryStore.getState().clear(WS)
    expect(useAiMemoryStore.getState().of(WS).entries).toHaveLength(0)
    expect(useAiMemoryStore.getState().of('ws_other').entries).toHaveLength(1)
  })

  it('a stored blob is normalised and capped when loaded', () => {
    const entries = Array.from({ length: MEMORY_LIMITS.entries + 10 }, (_, i) => ({ id: `e${i}`, kind: 'fact', key: `k${i}`, text: `t${i}`, at: '2026-01-01', hits: 1 }))
    const out = normalizeAiMemory({ [WS]: { entries: [...entries, { bad: true }] }, junk: 3 })
    expect(out[WS].entries).toHaveLength(MEMORY_LIMITS.entries)
    expect(out.junk).toBeUndefined()
    expect(normalizeAiMemory('nope')).toEqual({})
  })
})

describe('only relevant modules and records go to the model', () => {
  it('pickModules: the target and the named modules, with a bounded fallback', () => {
    const ms = [customers(), invoices(), projects()]
    expect(pickModules(ms, 'mark invoice 7 paid').map((m) => m.name)).toEqual(['Invoices'])
    expect(pickModules(ms, 'hello', { target: projects() }).map((m) => m.name)).toEqual(['Projects'])
    expect(pickModules(ms, 'nothing here', { max: 2 })).toHaveLength(2)
  })

  it('buildDigest sends the matching records with stable aliases, and stays under its size cap', () => {
    putModules(customers())
    const rows = Array.from({ length: 40 }, (_, i) => rec('mod_cus', `c${i}`, { name: i === 30 ? 'Zainab Ali' : `Person ${i}`, city: i % 2 ? 'Lahore' : 'Karachi' }))
    useRecordStore.getState().setAll(rows)
    const m = useModuleStore.getState().modules[0]
    const one = buildDigest([m], rows, m, 'delete zainab')
    expect([...one.alias.values()].map((r) => r.id)).toEqual(['c30'])
    expect(one.alias.get('r31')?.id).toBe('c30') // same alias as in the full list
    const all = buildDigest([m], rows, m, 'x')
    expect(all.alias.size).toBe(40)
    expect(all.alias.get('r31')?.id).toBe('c30')
    expect(buildDigest([m], rows, m, 'change every customer city').alias.size).toBe(40)
    const small = buildDigest([m], rows, m, 'x', 300, 600)
    expect(JSON.stringify(small.text).length).toBeLessThan(900)
    expect(small.alias.size).toBeLessThan(40)
    expect((small.text as { more?: number }[])[0].more).toBe(40 - small.alias.size)
  })
})
