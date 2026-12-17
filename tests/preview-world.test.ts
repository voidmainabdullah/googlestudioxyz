import { describe, expect, it } from 'vitest'
import { fromBlueprint, fromProject } from '#/components/studio/previewModel'
import { SAMPLE_BLUEPRINT } from '#/genius/sampleBlueprint'
import {
  PREVIEW_WORKSPACE_ID,
  buildPreviewWorld,
  designViewOf,
  seedRecords,
  selectionExists,
  selectionFromTarget,
  targetFromSelection,
  tryBuildPreviewWorld,
} from '#/genius/preview/world'
import { parseSelections, resolveSelection } from '#/genius/selection'
import { validateRecordData } from '#/utils/validation'
import type { Blueprint } from '#/genius/blueprint/schema'

const bp = SAMPLE_BLUEPRINT
const NOW = '2026-03-02T10:00:00.000Z'
const world = buildPreviewWorld(bp, { now: NOW })

describe('preview world: the generated modules, in order', () => {
  it('has the blueprint modules with the blueprint fields in the blueprint order and types', () => {
    const mods = world.config.modules.filter((m) => !m.system)
    expect(mods.map((m) => m.name)).toEqual(bp.modules.map((m) => m.plural))
    for (const bm of bp.modules) {
      const m = mods.find((x) => x.name === bm.plural)!
      const declared = bm.fields.map((f) => f.label)
      const mine = m.fields.map((f) => f.label)
      // the declared fields come first, in order (relationship and pipeline fields are added by the compiler)
      expect(mine.filter((l) => declared.includes(l))).toEqual(declared)
      for (const f of bm.fields) expect(m.fields.find((x) => x.label === f.label)?.type).toBeTruthy()
    }
  })

  it('maps store ids to the ids the AI knows, and the nav follows the design groups', () => {
    for (const bm of bp.modules) {
      const store = Object.entries(world.aiIds).find(([, ai]) => ai === bm.id)?.[0]
      expect(store, bm.id).toBeTruthy()
      expect(world.config.modules.some((m) => m.id === store)).toBe(true)
    }
    const navIds = world.nav.flatMap((g) => g.moduleIds)
    expect(navIds.length).toBe(bp.modules.length)
    expect(world.nav.map((g) => g.label)).toEqual(expect.arrayContaining(['Property', 'People', 'Operations']))
  })

  it('is deterministic for the same design (stable ids, so a refresh keeps a selection)', () => {
    const again = buildPreviewWorld(bp, { now: NOW })
    expect(again.config.forms.map((f) => f.id)).toEqual(world.config.forms.map((f) => f.id))
    expect(again.config.views.map((v) => v.id)).toEqual(world.config.views.map((v) => v.id))
    expect(again.records.map((r) => r.id)).toEqual(world.records.map((r) => r.id))
  })

  it('lives in its own workspace, never the user\'s', () => {
    expect(world.workspaceId).toBe(PREVIEW_WORKSPACE_ID)
    expect(world.config.modules.every((m) => m.workspaceId === PREVIEW_WORKSPACE_ID)).toBe(true)
    expect(world.records.every((r) => r.workspaceId === PREVIEW_WORKSPACE_ID)).toBe(true)
  })
})

describe('preview world: sample data per field type', () => {
  it('every seeded row passes the app\'s own validation', () => {
    for (const m of world.config.modules.filter((x) => !x.system)) {
      const rows = world.records.filter((r) => r.moduleId === m.id)
      expect(rows.length, m.name).toBeGreaterThan(0)
      for (const r of rows) {
        const errs = validateRecordData(m, r.data, { existing: rows, selfId: r.id })
        expect(errs, `${m.name} ${r.id}`).toEqual({})
      }
    }
  })

  it('relationship fields point at rows that exist', () => {
    const ids = new Set(world.records.map((r) => r.id))
    let seen = 0
    for (const m of world.config.modules) {
      for (const f of m.fields.filter((x) => x.relation)) {
        for (const r of world.records.filter((x) => x.moduleId === m.id)) {
          const v = r.data[f.id]
          for (const id of Array.isArray(v) ? v : v ? [v] : []) {
            seen++
            expect(ids.has(String(id)), `${m.name}.${f.label}`).toBe(true)
          }
        }
      }
    }
    expect(seen).toBeGreaterThan(0)
  })

  it('seeds types sensibly (email looks like an email, numbers are numbers, dropdowns use a real option)', () => {
    const residents = world.config.modules.find((m) => m.name === 'Residents')!
    const email = residents.fields.find((f) => f.type === 'email')!
    for (const r of world.records.filter((x) => x.moduleId === residents.id)) expect(String(r.data[email.id])).toMatch(/^[^@\s]+@[^@\s]+\.[^@\s]+$/)
    const rooms = world.config.modules.find((m) => m.name === 'Rooms')!
    const status = rooms.fields.find((f) => f.label === 'Status')!
    const optionIds = (status.options ?? []).map((o) => o.id)
    for (const r of world.records.filter((x) => x.moduleId === rooms.id)) expect(optionIds).toContain(r.data[status.id])
    const beds = rooms.fields.find((f) => f.label === 'Beds')!
    for (const r of world.records.filter((x) => x.moduleId === rooms.id)) expect(typeof r.data[beds.id]).toBe('number')
  })

  it('seedRecords honours the per-module count', () => {
    const { records } = seedRecords(world.config, { perModule: 2, now: NOW })
    for (const m of world.config.modules.filter((x) => !x.system)) expect(records.filter((r) => r.moduleId === m.id).length).toBeLessThanOrEqual(2)
  })
})

describe('preview world: bad designs', () => {
  it('a design that cannot be compiled gives an error, not an exception', () => {
    const r = tryBuildPreviewWorld({ meta: { name: 'Broken' } } as unknown as Blueprint)
    expect(r.world).toBeUndefined()
    expect(r.error).toBeTruthy()
    const app = fromBlueprint({ meta: { name: 'Broken' } } as unknown as Blueprint)
    expect(app.world).toBeNull()
    expect(app.error).toBeTruthy()
  })
})

describe('preview model for Studio', () => {
  it('lists the pages by the AI ids, with names and icons from the design', () => {
    const app = fromBlueprint(bp)
    expect(app.world).not.toBeNull()
    expect(app.name).toBe('Hostel manager')
    expect(app.modules.map((m) => m.id)).toEqual(bp.modules.map((m) => m.id))
    expect(app.modules.map((m) => m.plural)).toEqual(bp.modules.map((m) => m.plural))
    expect(app.modules.every((m) => !!m.icon)).toBe(true)
  })

  it('survives being stored and read back as JSON (the standalone preview tab)', () => {
    const app = fromBlueprint(bp)
    const back = JSON.parse(JSON.stringify(app))
    expect(back.world.config.modules.length).toBe(app.world!.config.modules.length)
    expect(back.world.records.length).toBe(app.world!.records.length)
  })

  it('a published project is previewed with sample records, never its own', () => {
    const own = { ...world.config, workspaceId: 'ws_real' }
    const app = fromProject('My CRM', own)
    expect(app.world?.source).toBe('project')
    expect(app.world?.records.length).toBeGreaterThan(0)
    expect(app.modules.length).toBe(world.config.modules.filter((m) => !m.system).length)
  })
})

describe('preview world: selections', () => {
  const mod = world.config.modules.find((m) => m.name === 'Residents')!
  const aiModule = world.aiIds[mod.id]
  const email = mod.fields.find((f) => f.type === 'email')!

  it('a field target becomes a selection with the AI ids and the current settings', () => {
    const sel = selectionFromTarget(world, { kind: 'field', moduleId: mod.id, fieldId: email.id, label: 'Email' })
    expect(sel).toMatchObject({ kind: 'field', moduleId: aiModule, fieldId: email.id, label: 'Email' })
    expect(sel.config).toMatchObject({ type: 'email', label: email.label })
    expect(parseSelections([sel])).toHaveLength(1)
    expect(resolveSelection(sel, world.view)).toMatchObject({ resolved: true, module: { id: aiModule }, field: { id: email.id } })
  })

  it('a module target lists its fields', () => {
    const sel = selectionFromTarget(world, { kind: 'module', moduleId: mod.id, label: 'Residents' })
    expect(sel.moduleId).toBe(aiModule)
    expect((sel.config as { fields: unknown[] }).fields).toHaveLength(mod.fields.length)
  })

  it('a form target (the default form too) resolves against the design', () => {
    const form = world.config.forms.find((f) => f.moduleId === mod.id)
    const sel = selectionFromTarget(world, { kind: 'form', moduleId: mod.id, formId: form?.id, label: 'Form: New resident' })
    expect(resolveSelection(sel, world.view).resolved).toBe(true)
    expect(selectionExists(world, sel)).toBe(true)
  })

  it('a data target keeps the record, the field, the value shown and the record as the person saw it', () => {
    const rec = world.records.find((r) => r.moduleId === mod.id)!
    const sel = selectionFromTarget(world, { kind: 'data', moduleId: mod.id, fieldId: email.id, recordId: rec.id, label: 'Ada · Email', text: String(rec.data[email.id] ?? '') })
    expect(sel).toMatchObject({ kind: 'data', moduleId: aiModule, fieldId: email.id, recordId: rec.id })
    expect(sel.config).toMatchObject({ field: email.label })
    expect(selectionExists(world, sel)).toBe(true)
    expect(selectionExists(world, { ...sel, recordId: 'nope' })).toBe(false)
    expect(targetFromSelection(world, sel)).toMatchObject({ kind: 'data', recordId: rec.id })
  })

  it('the inverse finds the same store ids again', () => {
    const sel = selectionFromTarget(world, { kind: 'field', moduleId: mod.id, fieldId: email.id, label: 'Email' })
    expect(targetFromSelection(world, sel)).toMatchObject({ kind: 'field', moduleId: mod.id, fieldId: email.id })
  })

  it('tells whether the target still exists after the design changes', () => {
    const sel = selectionFromTarget(world, { kind: 'field', moduleId: mod.id, fieldId: email.id, label: 'Email' })
    expect(selectionExists(world, sel)).toBe(true)
    const trimmed = { ...bp, modules: bp.modules.filter((m) => m.id !== 'residents'), relationships: [] } as unknown as Blueprint
    const view = designViewOf(trimmed)
    expect(view).toBeDefined()
    expect(view!.modules.some((m) => m.id === 'residents')).toBe(false)
    expect(selectionExists({ ...world, view: view! }, sel)).toBe(false)
  })

  it('designViewOf uses the blueprint ids, the ones the model refers to', () => {
    const view = designViewOf(bp)!
    expect(view.modules.map((m) => m.id)).toEqual(expect.arrayContaining(bp.modules.map((m) => m.id)))
  })
})
