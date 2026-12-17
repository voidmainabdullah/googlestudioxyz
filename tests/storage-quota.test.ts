import { describe, expect, it } from 'vitest'
import { DEFAULT_FREE_STORAGE_BYTES, GIB, checkQuota, formatBytes, objectPath, usagePercent } from '#/lib/storageQuota'

const state = (used: number, reserved = 0, limit = GIB) => ({ usedBytes: used, reservedBytes: reserved, limitBytes: limit })

describe('storage quota', () => {
  it('the free allocation is exactly 1 GiB', () => {
    expect(DEFAULT_FREE_STORAGE_BYTES).toBe(1073741824)
  })
  it('allows a file that fits and reports what remains', () => {
    expect(checkQuota(state(100), 900)).toEqual({ ok: true, remainingAfter: GIB - 1000 })
  })
  it('allows a file that exactly fills the quota, refuses one byte more', () => {
    expect(checkQuota(state(GIB - 10), 10).ok).toBe(true)
    const r = checkQuota(state(GIB - 10), 11)
    expect(r).toMatchObject({ ok: false, code: 'quota_exceeded', remainingBytes: 10 })
  })
  it('counts in-flight reservations, so two concurrent uploads cannot both squeeze in', () => {
    const afterFirst = state(0, GIB - 5)
    expect(checkQuota(afterFirst, 10)).toMatchObject({ ok: false, code: 'quota_exceeded' })
  })
  it('enforces the per-file cap and rejects invalid sizes', () => {
    expect(checkQuota(state(0), 600, 500)).toMatchObject({ ok: false, code: 'file_too_large' })
    expect(checkQuota(state(0), -1)).toMatchObject({ ok: false, code: 'invalid_size' })
    expect(checkQuota(state(0), Number.NaN)).toMatchObject({ ok: false, code: 'invalid_size' })
  })
  it('the limit is an input (from the plan), not a constant', () => {
    expect(checkQuota(state(0, 0, 10 * GIB), 5 * GIB).ok).toBe(true)
    expect(checkQuota(state(0, 0, 0), 1).ok).toBe(false)
  })
  it('gives a human-readable limit message', () => {
    const r = checkQuota(state(GIB - 1024), 4096)
    expect(!r.ok && r.message).toMatch(/4 KB.*1 KB left of 1 GB/)
  })
  it('formats sizes and percentages', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(GIB)).toBe('1 GB')
    expect(usagePercent(state(GIB / 2))).toBe(50)
    expect(usagePercent(state(10, 0, 0))).toBe(100)
  })
  it('puts every object under the owner folder and sanitises names', () => {
    const p = objectPath('user-1', 'file-1', '../../etc/pass wd.png')
    expect(p.startsWith('user-1/file-1/')).toBe(true)
    expect(p).not.toContain('..')
  })
})
