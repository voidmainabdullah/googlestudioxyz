import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Guards against the drift the AI audit found: subsystems that were built, tested and never connected to anything a user can
 * reach. Every module under src/ must be reachable from the app's entry points (routes, router, pages, server entry). A
 * module that is not reachable has to be listed below on purpose; the list may only shrink: wiring one up (or deleting it)
 * means removing it here, and a new unreachable module fails this test.
 */
const KNOWN_UNREACHABLE = [
  'components/files/Attachments',
  'components/files/ImportAssistant',
  'components/layout/Wordmark',
  'components/studio/response/FindingSection',
  'components/views/ViewKit',
  'genius/intelligence/automation',
  'genius/intelligence/entities',
  'genius/intelligence/eval/runner',
  // ADR-1: replaced by the shared pipeline in src/server/ai; delete once Geni's server-side memory is verified in production
  'genius/intelligence/memory',
  'genius/intelligence/orchestrator',
  'genius/plan/metrics',
  'imports/rows',
  'lib/creditLedger',
  'server/ai/direct',
  'server/ai/prompt',
  // reachable only through the modules above
  'components/views/HoverDetails',
  'components/views/QuickPreview',
  'components/views/ViewPanels',
  'components/views/adapter',
  'components/views/layouts/KanbanBoard',
  'components/views/layouts/RowParts',
  'components/views/layouts/SimpleLayouts',
  'components/views/layouts/TableLayout',
  'components/views/layouts/layoutProps',
  'components/views/useSavedViews',
  'files/attachStore',
  'genius/intelligence/actionEngine',
  'genius/intelligence/chatEvents',
  'genius/intelligence/eval/dataset',
  'genius/intelligence/trace',
  'imports/commit',
  'imports/mapping',
  'imports/plan',
  'lib/views',
  'lib/views/logic',
  'lib/views/types',
  'stores/importAssistantStore',
]

const root = join(process.cwd(), 'src')
const walk = (d: string, out: string[] = []) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(ts|tsx)$/.test(f) && !f.endsWith('.d.ts') && !/\.test\.tsx?$/.test(f)) out.push(p)
  }
  return out
}
const key = (f: string) => relative(root, f).replace(/\.(ts|tsx)$/, '').replace(/\/index$/, '')

function unreachable(): string[] {
  const files = walk(root)
  const byKey = new Map(files.map((f) => [key(f), f]))
  const deps = new Map<string, string[]>()
  const re = /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g
  for (const f of files) {
    const out: string[] = []
    for (const m of readFileSync(f, 'utf8').matchAll(re)) {
      let s = m[1]
      if (s.startsWith('#/') || s.startsWith('@/')) s = s.slice(2)
      else if (s.startsWith('.')) s = relative(root, resolve(dirname(f), s))
      else continue
      s = s.replace(/\/index$/, '')
      if (byKey.has(s)) out.push(s)
    }
    deps.set(key(f), out)
  }
  const entries = files.map(key).filter((k) => k.startsWith('routes/') || ['router', 'pages', 'routeTree.gen'].includes(k))
  const seen = new Set<string>(entries)
  const q = [...entries]
  while (q.length) for (const d of deps.get(q.pop()!) ?? []) if (!seen.has(d)) { seen.add(d); q.push(d) }
  return files.map(key).filter((k) => !seen.has(k)).sort()
}

describe('no silently orphaned subsystems', () => {
  const now = unreachable()
  it('every module is reachable from an entry point, or is on the known list', () => {
    expect(now.filter((k) => !KNOWN_UNREACHABLE.includes(k)), 'new modules nothing reaches: wire them up or delete them').toEqual([])
  })
  it('the known list only contains modules that are still unreachable', () => {
    expect(KNOWN_UNREACHABLE.filter((k) => !now.includes(k)), 'now reachable or gone: remove from KNOWN_UNREACHABLE').toEqual([])
  })
  it('Geni (genius-data ask) is wired to the shared memory pipeline', () => {
    expect(readFileSync(join(root, 'server/genius/assistant.ts'), 'utf8')).toMatch(/from '#\/server\/ai\/pipeline'/)
  })
})
