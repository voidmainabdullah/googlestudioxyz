/** Storage quota rules: mirror of reserve_upload in supabase/migrations/0004_storage.sql, plus display helpers. */
export const GIB = 1024 ** 3
/** The seeded Free Forever allocation. Only a seed/default: the real limit is always read from the user's plan in the database. */
export const DEFAULT_FREE_STORAGE_BYTES = GIB

export interface QuotaState {
  usedBytes: number
  reservedBytes: number
  limitBytes: number
}

export type QuotaDecision =
  | { ok: true; remainingAfter: number }
  | { ok: false; code: 'quota_exceeded' | 'file_too_large' | 'invalid_size'; remainingBytes: number; message: string }

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${i === 0 ? v : v >= 100 ? Math.round(v) : Math.round(v * 10) / 10} ${units[i]}`
}

/** The atomic rule: used + reserved + size <= limit. */
export function checkQuota(state: QuotaState, size: number, maxFileBytes?: number | null): QuotaDecision {
  const remaining = Math.max(state.limitBytes - state.usedBytes - state.reservedBytes, 0)
  if (!Number.isFinite(size) || size < 0) return { ok: false, code: 'invalid_size', remainingBytes: remaining, message: 'That file size is not valid.' }
  if (maxFileBytes != null && size > maxFileBytes) return { ok: false, code: 'file_too_large', remainingBytes: remaining, message: `This file is ${formatBytes(size)}; your plan allows files up to ${formatBytes(maxFileBytes)}.` }
  if (size > remaining) return { ok: false, code: 'quota_exceeded', remainingBytes: remaining, message: `Not enough storage: this file is ${formatBytes(size)} and you have ${formatBytes(remaining)} left of ${formatBytes(state.limitBytes)}. Delete files or upgrade your plan.` }
  return { ok: true, remainingAfter: remaining - size }
}

export function usagePercent(state: QuotaState): number {
  if (state.limitBytes <= 0) return 100
  return Math.min(100, Math.round(((state.usedBytes + state.reservedBytes) / state.limitBytes) * 1000) / 10)
}

/** Object key inside the private bucket: always `<user id>/<file id>/<sanitised name>`, matching the Storage RLS folder rule. */
export function objectPath(userId: string, fileId: string, fileName: string): string {
  // mirrors reserve_upload(): odd characters become "_", and runs of dots can never form a ".." segment
  const safe = ((fileName || 'file').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/\.{2,}/g, '.').replace(/^\.+/, '') || 'file').slice(0, 120)
  return `${userId}/${fileId}/${safe}`
}
