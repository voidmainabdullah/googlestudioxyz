import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { StudioView } from '#/components/studio/StudioView'
import { EMBED_NAME, embedPathOk, isEmbedded } from '#/components/workspace/embed'
import { isFromFrame, isToFrame } from '#/components/preview/protocol'
import { fromBlueprint } from '#/components/studio/previewModel'
import { SAMPLE_BLUEPRINT } from '#/genius/sampleBlueprint'

const noop = () => {}
const base = { title: 'New project', projects: [], onPickProject: noop, onHistory: noop, onNewChat: noop, chat: [{ id: 'c1', kind: 'user', text: 'hello' }] as never, running: false, asking: null, onSend: noop, onCancel: noop, onAnswers: noop, onSkip: noop, review: null, publish: { label: 'Publish', disabled: true, busy: false, onClick: noop }, onShare: noop, onOpenTab: noop }

describe('the live workspace in the preview panel', () => {
  it('with nothing selected or generated it shows the workspace overview and none of the preview-specific controls', () => {
    const html = renderToStaticMarkup(<StudioView {...base} app={null} />)
    expect(html).toContain('data-testid="workspace-frame"')
    expect(html).toContain('src="/overview"')
    expect(html).toContain(`name="${EMBED_NAME}"`)
    // the AI chat stays next to it
    expect(html).toContain('data-testid="studio"')
    // preview-specific controls are hidden
    for (const hidden of ['aria-label="Device"', 'aria-label="Page"', 'Open preview in a new tab', '>Share<', 'Publish']) expect(html, hidden).not.toContain(hidden)
    // Select works on the live workspace
    expect(html).toContain('aria-label="Select an element in the preview"')
    expect(html).not.toMatch(/aria-label="Select an element in the preview"[^>]*disabled=""/)
  })

  it('a generated design takes the panel with its own controls, and the workspace stays one tab away', () => {
    const html = renderToStaticMarkup(<StudioView {...base} app={fromBlueprint(SAMPLE_BLUEPRINT)} />)
    expect(html).toContain('Preview navigation')
    expect(html).toContain('aria-label="Device"')
    expect(html).toContain('aria-label="Page"')
    expect(html).toContain('>Share<')
    expect(html).not.toContain('data-testid="workspace-frame"')
    expect(html).toContain('aria-label="Workspace"')
  })
})

describe('workspace frame protocol', () => {
  it('accepts navigation into the frame and the location out of it, nothing else', () => {
    expect(isToFrame({ t: 'geni:navigate', to: '/m/students' })).toBe(true)
    expect(isFromFrame({ t: 'geni:location', path: '/m/students' })).toBe(true)
    expect(isToFrame({ t: 'geni:eval', code: '1' })).toBe(false)
  })
  it('only opens pages of this app, never another site, Genius itself or the API', () => {
    for (const ok of ['/overview', '/m/abc', '/r/mod/rec?x=1', '/modules#top']) expect(embedPathOk(ok), ok).toBe(true)
    for (const bad of ['//evil.test', 'https://evil.test', 'javascript:alert(1)', '/genius', '/genius?x=1', '/api/crm', '/login', '', '/a b', 42]) expect(embedPathOk(bad), String(bad)).toBe(false)
  })
  it('is not "embedded" in an ordinary page', () => {
    expect(isEmbedded()).toBe(false)
  })
})
