import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.fn(async () => ({ ok: true }))
vi.mock('#/lib/api', () => ({ api: (...a: unknown[]) => (api as (...x: unknown[]) => Promise<unknown>)(...a) }))
vi.mock('#/genius/auth/authStore', () => ({ useAuthStore: () => true }))

beforeEach(() => {
  api.mockClear()
  vi.resetModules()
  const store = new Map<string, string>()
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) })
})

describe('AI prefetch (client)', () => {
  it('fires once per surface per warm window, with a clipped workspace summary', async () => {
    const { prefetchAi } = await import('#/hooks/useAiPrefetch')
    prefetchAi('geni', 'w'.repeat(5000))
    prefetchAi('geni')
    prefetchAi('studio')
    expect(api).toHaveBeenCalledTimes(2)
    const [path, opts] = api.mock.calls[0] as unknown as [string, { body: { surface: string; workspace: string } }]
    expect(path).toBe('/api/ai-prefetch')
    expect(opts.body.surface).toBe('geni')
    expect(opts.body.workspace).toHaveLength(2000)
  })

  it('is silent when the request fails', async () => {
    api.mockRejectedValueOnce(new Error('offline'))
    const { prefetchAi } = await import('#/hooks/useAiPrefetch')
    expect(() => prefetchAi('geni')).not.toThrow()
    await Promise.resolve()
  })
})
