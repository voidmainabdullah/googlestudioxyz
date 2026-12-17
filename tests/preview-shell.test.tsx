import { beforeAll, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { PreviewShell } from '#/components/preview/PreviewShell'
import { OVERVIEW_PAGE, isFromFrame, isToFrame } from '#/components/preview/protocol'
import { loadWorld } from '#/components/preview/sandbox'
import { buildPreviewWorld } from '#/genius/preview/world'
import { SAMPLE_BLUEPRINT } from '#/genius/sampleBlueprint'
import { useRecordStore } from '#/stores/recordStore'
import { useModuleStore } from '#/stores/moduleStore'

const world = buildPreviewWorld(SAMPLE_BLUEPRINT, { now: '2026-03-02T10:00:00.000Z' })
const noop = () => {}

describe('preview shell: the real app around the generated modules', () => {
  beforeAll(() => loadWorld(world))

  it('draws the dark sidebar with the workspace pill, the nav rows and the overview active', () => {
    const html = renderToStaticMarkup(<PreviewShell world={world} page={OVERVIEW_PAGE} onPage={noop} />)
    expect(html).toContain('Preview navigation')
    expect(html).toContain('bg-[#212121]')
    expect(html).toContain('Hostel manager')
    for (const m of SAMPLE_BLUEPRINT.modules) expect(html).toContain(m.plural)
    expect(html).toMatch(/aria-current="page"[^>]*>[^]*?Overview/)
  })

  it('every module page renders its own records page with the module marker', () => {
    for (const bm of SAMPLE_BLUEPRINT.modules) {
      const html = renderToStaticMarkup(<PreviewShell world={world} page={bm.id} onPage={noop} />)
      expect(html, bm.id).toContain(`Module: ${bm.plural}`)
      expect(html, bm.id).toContain('Records')
    }
  })

  it('loading a world replaces the frame stores and keeps everything preview-local', () => {
    loadWorld(world)
    expect(useModuleStore.getState().modules.map((m) => m.id)).toEqual(world.config.modules.map((m) => m.id))
    expect(useRecordStore.getState().records.length).toBe(world.records.length)
    const first = world.config.modules.find((m) => !m.system)!
    const res = useRecordStore.getState().create(first.id, {})
    // an invalid record is refused with field errors (required fields), not written
    if (first.fields.some((f) => f.required)) expect(res.errors).toBeTruthy()
    loadWorld(world)
    expect(useRecordStore.getState().records.length).toBe(world.records.length)
  })
})

describe('preview protocol', () => {
  it('accepts only its own message shapes', () => {
    expect(isToFrame({ t: 'geni:select-mode', on: true })).toBe(true)
    expect(isToFrame({ t: 'geni:clear' })).toBe(true)
    expect(isToFrame({ t: 'evil' })).toBe(false)
    expect(isToFrame(null)).toBe(false)
    expect(isFromFrame({ t: 'geni:ready' })).toBe(true)
    expect(isFromFrame({ t: 'geni:select-mode', on: true })).toBe(false)
  })
})
