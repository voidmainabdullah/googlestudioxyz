import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { buildProvider, healthHandler, resetQuota } from '#/genius/server/handlers'

const SB = { url: 'https://x.supabase.co', key: 'k' }

describe('provider selection: Gemini is the only provider', () => {
  it('is always Gemini, whatever other variables are present', () => {
    resetQuota()
    expect(buildProvider({ GEMINI_API_KEY: 'a' }).provider.name).toBe('gemini')
    expect(buildProvider({}).provider.name).toBe('gemini')
    for (const other of ['deepseek', 'openai', 'claude', 'anthropic']) {
      expect(buildProvider({ GEMINI_API_KEY: 'a', GENIUS_PROVIDER: other, DEEPSEEK_API_KEY: 'd', OPENAI_API_KEY: 'o', ANTHROPIC_API_KEY: 'c', AI_API_KEY: 'x', AI_BASE_URL: 'https://example.com' }).provider.name).toBe('gemini')
    }
  })

  it('health reports Gemini and the local quota, never a key', async () => {
    resetQuota()
    const h = await healthHandler({ env: { GEMINI_API_KEY: 'AIza_SECRET', DEEPSEEK_API_KEY: 'sk_SECRET' }, supabase: SB }, undefined)
    expect(h).toMatchObject({ geminiConfigured: true, provider: 'gemini' })
    expect(JSON.stringify(h)).not.toMatch(/SECRET|deepseek/i)
  })

  it('the DeepSeek adapter is gone and no source file mentions another AI vendor', () => {
    expect(existsSync('src/genius/ai/deepseek.ts')).toBe(false)
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.(ts|tsx|json)$/.test(n) && !/routeTree|bun\.lock/.test(n) && /groq|deepseek|openai|anthropic|claude/i.test(readFileSync(p, 'utf8'))) hits.push(p)
      }
    }
    walk('src')
    expect(hits).toEqual([])
  })

  it('the Vite config only exposes VITE_ / NEXT_PUBLIC_ variables to the browser', () => {
    expect(readFileSync('vite.config.ts', 'utf8')).toMatch(/envPrefix:\s*\['VITE_', 'NEXT_PUBLIC_'\]/)
  })
})
