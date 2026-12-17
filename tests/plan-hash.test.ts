import { describe, expect, it } from 'vitest'
import { useSettingsStore } from '#/stores/settingsStore'
import { canonicalJson, checkConfigApproval, configPlanHash, checkApproval, computePlanHash, sha256Hex } from '../src/genius/service/planHash'

const plan = (over: Record<string, unknown> = {}) => ({ kind: 'patch' as const, workspaceId: 'w1', baseRevision: 'rev_1', changes: [], patch: { ops: [{ op: 'add_field', name: 'Phone' }] } as never, ...over })

describe('plan hash binding', () => {
  it('matches the SHA-256 reference vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('a'.repeat(1000))).toBe('41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3')
  })
  it('is independent of key order', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(canonicalJson({ a: [2, { c: 2, d: 1 }], b: 1 }))
    expect(computePlanHash(plan())).toBe(computePlanHash({ ...plan(), patch: { ops: [{ name: 'Phone', op: 'add_field' }] } as never }))
  })
  it('approves the exact reviewed plan', () => {
    expect(checkApproval(plan(), computePlanHash(plan())).ok).toBe(true)
  })
  it('voids approval when anything in the plan changes', () => {
    const h = computePlanHash(plan())
    for (const changed of [plan({ baseRevision: 'rev_2' }), plan({ patch: { ops: [{ op: 'remove_field', name: 'Phone' }] } }), plan({ destination: { mode: 'new' } }), plan({ workspaceId: 'w2' })]) {
      expect(checkApproval(changed as never, h).ok).toBe(false)
    }
  })
  it('refuses a made-up hash', () => {
    expect(checkApproval(plan(), 'deadbeef').ok).toBe(false)
  })
  it('binds approval to the signed-in user: another user cannot reuse it', () => {
    const set = (id: string) => useSettingsStore.setState((st) => ({ settings: { ...st.settings, currentUserId: id } }))
    const before = useSettingsStore.getState().settings.currentUserId
    try {
      set('user_a')
      const h = computePlanHash(plan())
      const cfg = { workspaceId: 'w1', kind: 'calculations', body: { name: 'x' }, entity: 'm1' }
      const ch = configPlanHash(cfg)
      expect(checkApproval(plan(), h).ok).toBe(true)
      expect(checkConfigApproval({ ...cfg, planHash: ch }, ch).ok).toBe(true)
      set('user_b')
      expect(checkApproval(plan(), h).ok).toBe(false)
      expect(checkConfigApproval({ ...cfg, planHash: ch }, ch).ok).toBe(false)
    } finally { set(before as string) }
  })
})
