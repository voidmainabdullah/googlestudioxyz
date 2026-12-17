import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PreviewFrame } from '#/components/preview/PreviewFrame'
import { OVERVIEW_PAGE, isFromFrame } from '#/components/preview/protocol'
import { fromBlueprint, fromProject, plainError, readStashedPreview, stashPreview, trimPreview, PREVIEW_KEY, type PApp } from '#/components/studio/previewModel'
import { emptyConfig } from '#/genius/config/model'
import { SAMPLE_BLUEPRINT } from '#/genius/sampleBlueprint'
import type { Blueprint } from '#/genius/blueprint/schema'
import { defaultRoles } from '#/services/storage/settingsStorage'

const noop = () => {}
const frame = (p: { world: PApp['world']; error?: string }) =>
  renderToStaticMarkup(<PreviewFrame world={p.world} error={p.error} page={OVERVIEW_PAGE} onPage={noop} device="desktop" selectMode={false} held={[]} onAsk={noop} />)

/** A localStorage that holds at most `limit` characters, like a nearly full browser store. */
function stubStorage(limit: number) {
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      const used = [...data].filter(([key]) => key !== k).reduce((n, [, val]) => n + val.length, 0)
      if (used + v.length > limit) throw new DOMException('quota', 'QuotaExceededError')
      data.set(k, v)
    },
    removeItem: (k: string) => void data.delete(k),
  })
  return data
}

afterEach(() => vi.unstubAllGlobals())

describe('the preview of a design never throws into the page', () => {
  it('a design the compiler cannot handle becomes an error the panel can show, not an exception', () => {
    const broken = { ...SAMPLE_BLUEPRINT, modules: [null] } as unknown as Blueprint
    const app = fromBlueprint(broken)
    expect(app.world).toBeNull()
    expect(app.error).toBeTruthy()
    expect(app.error!.length).toBeLessThanOrEqual(240)
  })
  it('a project with odd data becomes an error too', () => {
    const cfg = { ...emptyConfig('ws_x', defaultRoles()), modules: [null] } as never
    const app = fromProject('Odd', cfg)
    expect(app.world).toBeNull()
    expect(app.error).toBeTruthy()
  })
  it('plainError is one short sentence, never an object dump', () => {
    expect(plainError(new Error('a\n  b   c'))).toBe('a b c')
    expect(plainError({ weird: true })).toBe('The design could not be previewed')
    expect(plainError('x'.repeat(500))).toHaveLength(240)
  })
})

describe('the preview frame has loading and error states', () => {
  const app = fromBlueprint(SAMPLE_BLUEPRINT)
  it('a drawn design: the frame is there and says it is loading until the frame reports in', () => {
    const html = frame({ world: app.world })
    expect(html).toContain('<iframe')
    expect(html).toContain('data-testid="preview-loading"')
    expect(html).not.toContain('preview-failed')
  })
  it('a design that could not be drawn shows the reason instead of an endless spinner or an empty frame', () => {
    const html = frame({ world: null, error: 'The design could not be previewed' })
    expect(html).toContain('data-testid="preview-error"')
    expect(html).toContain('The design could not be previewed')
    expect(html).not.toContain('<iframe')
    expect(html).not.toContain('preview-loading')
  })
  it('the frame can report a crash to Studio, which accepts the message', () => {
    expect(isFromFrame({ t: 'geni:error', message: 'boom' })).toBe(true)
  })
})

describe('opening the preview in a new tab with a big design', () => {
  const big = (): PApp => {
    const app = fromBlueprint(SAMPLE_BLUEPRINT)
    // inflate: many more sample rows per module than a real preview has
    const rows = app.world!.records.flatMap((r) => Array.from({ length: 80 }, (_, i) => ({ ...r, id: `${r.id}_${i}`, data: { ...r.data, pad: 'x'.repeat(400) } })))
    return { ...app, world: { ...app.world!, records: rows } }
  }

  it('fits whole when there is room', () => {
    stubStorage(10_000_000)
    const app = fromBlueprint(SAMPLE_BLUEPRINT)
    expect(stashPreview(app)).toBe(true)
    expect(readStashedPreview()?.world?.records.length).toBe(app.world!.records.length)
  })

  it('falls back to fewer sample rows (never fewer than 3 per module) instead of silently doing nothing', () => {
    const app = big()
    const whole = JSON.stringify(app).length
    stubStorage(Math.floor(whole / 8))
    expect(stashPreview(app)).toBe(true)
    const read = readStashedPreview()!
    expect(read.world!.records.length).toBeLessThan(app.world!.records.length)
    const perModule = new Map<string, number>()
    for (const r of read.world!.records) perModule.set(r.moduleId, (perModule.get(r.moduleId) ?? 0) + 1)
    expect([...perModule.values()].every((n) => n >= 3)).toBe(true)
    // the design itself is untouched: only illustrative rows were dropped
    expect(read.world!.config.modules).toEqual(app.world!.config.modules)
  })

  it('reports failure when even the smallest copy does not fit, and leaves no half-written copy', () => {
    const data = stubStorage(100)
    expect(stashPreview(fromBlueprint(SAMPLE_BLUEPRINT))).toBe(false)
    expect(data.has(PREVIEW_KEY)).toBe(false)
  })

  it('a full store of the app\'s own data does not stop the preview from replacing its previous copy', () => {
    const data = stubStorage(60_000)
    data.set(PREVIEW_KEY, 'x'.repeat(50_000))
    expect(stashPreview(fromBlueprint(SAMPLE_BLUEPRINT))).toBe(true)
    expect(readStashedPreview()?.world).toBeTruthy()
  })

  it('trimPreview leaves an error-only preview alone', () => {
    const e: PApp = { name: 'x', modules: [], world: null, error: 'nope' }
    expect(trimPreview(e, 3)).toBe(e)
  })
})

describe('reading what the new tab was given', () => {
  beforeEach(() => stubStorage(1_000_000))
  it('nothing stored is "nothing yet"; stored junk is "unreadable"; a stored error is still shown', () => {
    expect(readStashedPreview()).toBeUndefined()
    localStorage.setItem(PREVIEW_KEY, '{not json')
    expect(readStashedPreview()).toBeNull()
    localStorage.setItem(PREVIEW_KEY, JSON.stringify({ name: 'old', modules: [] }))
    expect(readStashedPreview()).toBeNull()
    localStorage.setItem(PREVIEW_KEY, JSON.stringify({ name: 'x', modules: [], world: null, error: 'could not be drawn' }))
    expect(readStashedPreview()?.error).toBe('could not be drawn')
  })
})

describe('the generated project loads and renders end to end (the fixture the AI tests use)', () => {
  it('a letting-agency blueprint builds a preview with every module reachable from the page menu', () => {
    const bp = JSON.parse(readFileSync(new URL('./fixtures/ai-letting-blueprint.json', import.meta.url), 'utf8')) as Blueprint
    const app = fromBlueprint(bp)
    expect(app.error).toBeUndefined()
    expect(app.modules.length).toBe(bp.modules.length)
    expect(frame({ world: app.world })).toContain('<iframe')
  })
})
