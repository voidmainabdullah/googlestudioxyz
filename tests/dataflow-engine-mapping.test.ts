import { describe, expect, it } from 'vitest'
import type { Module } from '#/types'
import { SchemaCatalog, toDefinition, validateFlow } from '#/engine/dataflow'
import { DEFAULT_CONFIG } from '#/builders/DataFlow/model/adapter'
import { fromDefinition, MappingTranslationError, pathBetween, toFlowInput, toMappingRun } from '#/builders/DataFlow/model/engineMapping'
import type { FieldMapping, MappingConfig, MappingTransform } from '#/builders/DataFlow/model/types'

const opt = (...xs: [string, string][]) => xs.map(([id, label]) => ({ id, label }))
const DEALS = { id: 'deals', name: 'Deals', fields: [
  { id: 'title', label: 'Title', type: 'shortText' },
  { id: 'amount', label: 'Amount', type: 'currency' },
  { id: 'stage', label: 'Stage', type: 'dropdown', options: opt(['won', 'Won'], ['lost', 'Lost']) },
  { id: 'closed', label: 'Closed on', type: 'date' },
  { id: 'company', label: 'Company', type: 'relationship', relation: { moduleId: 'companies', cardinality: 'many-to-one' } },
] }
const COMPANIES = { id: 'companies', name: 'Companies', fields: [
  { id: 'name', label: 'Name', type: 'shortText' },
  { id: 'last_deal', label: 'Last deal', type: 'shortText' },
  { id: 'last_close', label: 'Last close', type: 'date' },
  { id: 'revenue', label: 'Revenue', type: 'number' },
] }
const TASKS = { id: 'tasks', name: 'Tasks', fields: [{ id: 'title', label: 'Title', type: 'shortText' }] }
const MODULES = [DEALS, COMPANIES, TASKS] as unknown as Module[]
const catalog = new SchemaCatalog(MODULES as never)

const mapping = (source: [string, string], target: [string, string], cfg: Partial<MappingConfig> = {}) =>
  ({ ...DEFAULT_CONFIG, ...cfg, id: 'fmap_1', source: { moduleId: source[0], fieldId: source[1] }, target: { moduleId: target[0], fieldId: target[1] } }) as FieldMapping
const check = (m: FieldMapping) => validateFlow(toDefinition(toFlowInput(m, MODULES), 'w1'), catalog)

describe('canvas mapping -> engine definition', () => {
  it('follows the relationship field forward, or backward from the other module', () => {
    expect(pathBetween(MODULES, { moduleId: 'deals', fieldId: 'title' }, { moduleId: 'companies', fieldId: 'name' })).toEqual([{ fieldId: 'company', objectId: 'companies', direction: 'forward' }])
    expect(pathBetween(MODULES, { moduleId: 'companies', fieldId: 'name' }, { moduleId: 'deals', fieldId: 'title' })).toEqual([{ fieldId: 'company', objectId: 'deals', direction: 'reverse' }])
    expect(pathBetween(MODULES, { moduleId: 'deals', fieldId: 'title' }, { moduleId: 'deals', fieldId: 'title' })).toEqual([])
    expect(() => toFlowInput(mapping(['deals', 'title'], ['tasks', 'title']), MODULES)).toThrow(MappingTranslationError)
  })

  it.each<[MappingTransform, [string, string], [string, string], Partial<MappingConfig>?]>([
    ['none', ['deals', 'title'], ['companies', 'last_deal']],
    ['trim', ['deals', 'title'], ['companies', 'last_deal']],
    ['uppercase', ['deals', 'title'], ['companies', 'last_deal']],
    ['lowercase', ['deals', 'title'], ['companies', 'last_deal']],
    ['to_text', ['deals', 'amount'], ['companies', 'last_deal']],
    ['to_number', ['deals', 'title'], ['companies', 'revenue']],
    ['round', ['deals', 'amount'], ['companies', 'revenue']],
    ['date_only', ['deals', 'closed'], ['companies', 'last_close']],
    ['template', ['deals', 'title'], ['companies', 'last_deal'], { template: 'Deal: {{value}} ({{value}})' }],
  ])('transform %s produces a definition the engine accepts', (transform, s, t, extra) => {
    const v = check(mapping(s, t, { transform, ...extra }))
    expect(v.errors).toEqual([])
  })

  it('translates every condition operator, "any" mode and option labels', () => {
    const conditions = [
      { id: 'c1', fieldId: 'stage', op: 'equals' as const, value: 'Won' },
      { id: 'c2', fieldId: 'amount', op: 'greater' as const, value: '100' },
      { id: 'c3', fieldId: 'title', op: 'contains' as const, value: 'renewal' },
      { id: 'c4', fieldId: 'title', op: 'not_contains' as const, value: 'test' },
      { id: 'c5', fieldId: 'closed', op: 'not_empty' as const },
    ]
    const all = toFlowInput(mapping(['deals', 'title'], ['companies', 'last_deal'], { conditions }), MODULES)
    expect(all.conditions?.[0]).toEqual({ fieldId: 'stage', op: 'equals', value: 'won' })
    expect(all.conditions?.[1]).toEqual({ fieldId: 'amount', op: 'greater', value: 100 })
    expect(check(mapping(['deals', 'title'], ['companies', 'last_deal'], { conditions })).errors).toEqual([])
    const any = toFlowInput(mapping(['deals', 'title'], ['companies', 'last_deal'], { conditions, conditionMode: 'any' }), MODULES)
    expect(any.conditions).toHaveLength(1)
    expect(check(mapping(['deals', 'title'], ['companies', 'last_deal'], { conditions, conditionMode: 'any' })).errors).toEqual([])
  })

  it('maps the four conflict policies onto the engine’s two, and refuses a value map combined with a transformation', () => {
    const p = (conflictPolicy: MappingConfig['conflictPolicy']) => toFlowInput(mapping(['deals', 'title'], ['companies', 'last_deal'], { conflictPolicy }), MODULES).conflictPolicy
    expect([p('overwrite'), p('newest_wins'), p('keep_existing'), p('only_if_empty')]).toEqual(['overwrite', 'overwrite', 'keep_existing', 'keep_existing'])
    expect(() => toFlowInput(mapping(['deals', 'stage'], ['companies', 'last_deal'], { transform: 'uppercase', valueMap: [{ id: 'v', from: 'Won', to: 'yes' }] }), MODULES)).toThrow(/either a value mapping or a transformation/)
  })

  it('round-trips the inspector settings through the stored definition', () => {
    const cfg: Partial<MappingConfig> = { conditionMode: 'any', conditions: [{ id: 'c1', fieldId: 'stage', op: 'equals', value: 'Won' }, { id: 'c2', fieldId: 'title', op: 'contains', value: 'x' }], transform: 'template', template: 'Deal {{value}}', nullHandling: 'default', defaultValue: 'n/a', conflictPolicy: 'only_if_empty' }
    const def = toDefinition(toFlowInput(mapping(['deals', 'title'], ['companies', 'last_deal'], cfg), MODULES), 'w1')
    expect(fromDefinition(def)).toEqual({ ...DEFAULT_CONFIG, ...cfg, enabled: false })
  })

  it('keeps parts of a flow written elsewhere that the canvas cannot show, unless they are changed', () => {
    const genius = toDefinition({ id: 'g1', name: 'Revenue', source: { objectId: 'deals', fieldId: 'amount' }, target: { objectId: 'companies', fieldId: 'revenue' }, path: [{ fieldId: 'company', objectId: 'companies', direction: 'forward' }], conditions: [{ expr: '{amount} > 0' }], value: { kind: 'expression', expr: '{amount} * 2' } }, 'w1')
    const shown = fromDefinition(genius)
    expect(shown).toMatchObject({ transform: 'none', conditions: [], valueMap: [] })
    const m = { ...shown, id: 'g1', source: { moduleId: 'deals', fieldId: 'amount' }, target: { moduleId: 'companies', fieldId: 'revenue' } }
    const same = toFlowInput({ ...m, conflictPolicy: 'keep_existing' }, MODULES, genius)
    expect(same).toMatchObject({ name: 'Revenue', conditions: [{ expr: '{amount} > 0' }], value: { kind: 'expression', expr: '{amount} * 2' }, conflictPolicy: 'keep_existing' })
    const changed = toFlowInput({ ...m, conditions: [{ id: 'c', fieldId: 'amount', op: 'less', value: '9' }] }, MODULES, genius)
    expect(changed.conditions).toEqual([{ fieldId: 'amount', op: 'less', value: 9 }, { expr: '{amount} > 0' }])
  })

  it('describes engine runs for the run log', () => {
    const run = { id: 'r1', workspaceId: 'w1', flowId: 'fmap_1', flowVersion: 3, eventId: 'e', idempotencyKey: 'k', sourceRecordId: 'd1', sourceVersion: 2, depth: 0, attempts: 1, dryRun: false, changes: [], startedAt: '2026-12-14T10:00:00Z', finishedAt: '2026-12-14T10:00:01Z' }
    expect(toMappingRun({ ...run, status: 'applied', changes: [{ objectId: 'companies', recordId: 'c1', fieldId: 'last_deal', before: null, after: 'x' }] })).toMatchObject({ kind: 'run', status: 'success', message: 'v3 wrote 1 value (record d1)' })
    expect(toMappingRun({ ...run, status: 'skipped', reason: 'condition_false' })).toMatchObject({ status: 'skipped', message: 'v3 skipped: the conditions were not met (record d1)' })
    expect(toMappingRun({ ...run, status: 'dead_letter', attempts: 5, error: 'boom' })).toMatchObject({ status: 'error', message: 'v3 gave up after 5 attempts: boom' })
  })
})
