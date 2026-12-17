/**
 * In-isolate AI pipeline metrics for the owner's health view: cache hit rates per layer, latency per stage, model calls.
 * Counters live in memory (one Worker isolate); the durable record of every request is ai_audit_log. No tenant data is kept
 * here: only counts and timings.
 */
const SAMPLES = 200

interface Series {
  n: number
  total: number
  recent: number[]
}

const stages = new Map<string, Series>()
const counters = new Map<string, number>()
const models = new Map<string, number>()
let since = Date.now()

export function recordStage(stage: string, ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return
  const s = stages.get(stage) ?? { n: 0, total: 0, recent: [] }
  s.n += 1
  s.total += ms
  s.recent.push(ms)
  if (s.recent.length > SAMPLES) s.recent.shift()
  stages.set(stage, s)
}

export function count(name: string, by = 1) {
  counters.set(name, (counters.get(name) ?? 0) + by)
}

export function recordModel(model: string) {
  models.set(model, (models.get(model) ?? 0) + 1)
}

/** time an async stage; the timing is recorded even when it throws */
export async function timed<T>(stage: string, fn: () => Promise<T>, into?: Record<string, number>): Promise<T> {
  const t0 = Date.now()
  try {
    return await fn()
  } finally {
    const ms = Date.now() - t0
    recordStage(stage, ms)
    if (into) into[stage] = ms
  }
}

const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]
}

export interface MetricsSnapshot {
  since: string
  stages: { stage: string; count: number; avgMs: number; p95Ms: number }[]
  cache: { layer: string; hits: number; misses: number; hitRate: number }[]
  counters: Record<string, number>
  models: Record<string, number>
}

export function metricsSnapshot(): MetricsSnapshot {
  const layers = new Set([...counters.keys()].filter((k) => k.startsWith('cache.')).map((k) => k.split('.')[1]))
  return {
    since: new Date(since).toISOString(),
    stages: [...stages.entries()].map(([stage, s]) => ({ stage, count: s.n, avgMs: Math.round(s.total / s.n), p95Ms: Math.round(pct(s.recent, 95)) })).sort((a, b) => a.stage.localeCompare(b.stage)),
    cache: [...layers].map((layer) => {
      const hits = counters.get(`cache.${layer}.hit`) ?? 0
      const misses = counters.get(`cache.${layer}.miss`) ?? 0
      return { layer, hits, misses, hitRate: hits + misses ? Number((hits / (hits + misses)).toFixed(3)) : 0 }
    }),
    counters: Object.fromEntries([...counters.entries()].filter(([k]) => !k.startsWith('cache.'))),
    models: Object.fromEntries(models),
  }
}

export function resetMetrics() {
  stages.clear()
  counters.clear()
  models.clear()
  since = Date.now()
}
