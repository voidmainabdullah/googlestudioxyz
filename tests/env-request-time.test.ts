import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Worker secrets only appear on process.env while a request is being handled. Anything that reads them at module load
 * would see an empty value (and cache it). This guard scans the server code for top-level reads, and checks that Geni no
 * longer speaks any OpenAI-compatible protocol.
 */
const ROOT = join(__dirname, '..', 'src')
const SERVER_DIRS = ['server', 'genius/server', 'genius/ai/architect']
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) ? [p] : []
  })
const files = [
  ...SERVER_DIRS.flatMap((d) => {
    try {
      return walk(join(ROOT, d))
    } catch {
      return []
    }
  }),
  ...readdirSync(join(ROOT, 'routes')).filter((n) => /^api\./.test(n)).map((n) => join(ROOT, 'routes', n)),
]

/** a top-level (column 0) declaration that reads the environment right away */
const EAGER = /^(export\s+)?(const|let|var)\s[^=]*=\s*.*(process\.env|readServerEnv\(|readConfig\(|import\.meta\.env|getSupabaseConfig\(\))/

describe('server env is read at request time', () => {
  it('scans a meaningful set of server files', () => {
    expect(files.length).toBeGreaterThan(15)
  })
  it('no server module reads process.env / readConfig() / readServerEnv() at load', () => {
    const offenders: string[] = []
    for (const f of files) {
      const lines = readFileSync(f, 'utf8').split('\n')
      lines.forEach((l, i) => {
        // a one-line arrow function is lazy (evaluated per call), anything else on column 0 runs at import
        if (EAGER.test(l) && !/=>/.test(l)) offenders.push(`${f.replace(ROOT, 'src')}:${i + 1}: ${l.trim().slice(0, 100)}`)
      })
    }
    expect(offenders).toEqual([])
  })
})

describe('Genius is Gemini only', () => {
  const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')
  it('no OpenAI-compatible transport or AI_* variables remain in the Genius data path', () => {
    for (const rel of ['server/ai/gemini.ts', 'server/genius/assistant.ts', 'server/genius/http.ts', 'server/env.ts', 'routes/api.genius-data.ts']) {
      const src = read(rel)
      expect(src, rel).not.toMatch(/chat\/completions|AI_API_KEY|AI_MODEL|AI_BASE_URL|api\.openai\.com|authorization: `Bearer \$\{ai/)
    }
    expect(read('server/ai/gemini.ts')).toContain('x-goog-api-key')
  })
  it('the legacy Geni assistant is gone', () => {
    for (const rel of ['server/geni.ts', 'routes/api.geni.ts', 'geni', 'components/geni']) expect(() => statSync(join(ROOT, rel)), rel).toThrow()
  })
})
