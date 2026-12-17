import { runInBackground } from './background'
import type { AuditEntry, MemoryRepo } from './memoryRepo'
import { count, recordModel, recordStage } from './metrics'
import { estimateTokens } from './text'

/**
 * In-repo AI gateway (stands in for a hosted LLM gateway such as Portkey/Helicone/LiteLLM). Wraps every model call with:
 *   - per-tenant request rate limiting and a rolling token budget (estimated tokens in + out per hour);
 *   - the existing failover chain (the wrapped function is Geni's callModel / Studio's provider, unchanged);
 *   - per-call metrics: time to first byte of the successful model response (TTFT approximation: response headers arrive when the
 *     model starts streaming), total latency, estimated tokens, cache hit and the model that actually answered;
 *   - a tenant-scoped audit row written in the background (never blocks the reply).
 */
export interface GatewayLimits {
  requestsPerMinute: number
  tokensPerHour: number
}

export const DEFAULT_GATEWAY_LIMITS: GatewayLimits = { requestsPerMinute: 30, tokensPerHour: 600_000 }

export type Admission = { ok: true } | { ok: false; code: 'rate_limited' | 'budget_exhausted'; retryAfterMs: number }

export interface CallMetrics {
  model: string
  latencyMs: number
  ttftMs: number
  tokensIn: number
  tokensOut: number
  cacheHit: boolean
  attempts: number
}

/** A fetch wrapper that notes which model answered (from the request URL) and when its response headers arrived. */
export function instrumentedFetch(base: typeof fetch, t0 = Date.now()) {
  const stats: { model?: string; firstByteMs?: number; attempts: number } = { attempts: 0 }
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    stats.attempts += 1
    const res = await base(input, init)
    if (res.ok) {
      const m = /\/models\/([^:/?]+)[:?]/.exec(String(input instanceof Request ? input.url : input))
      stats.model = m ? decodeURIComponent(m[1]) : stats.model
      stats.firstByteMs = Date.now() - t0
    }
    return res
  }) as typeof fetch
  return { fetch: f, stats }
}

export class AiGateway {
  private reqs = new Map<string, number[]>()
  private tokens = new Map<string, { at: number; n: number }[]>()

  constructor(
    private limits: GatewayLimits = DEFAULT_GATEWAY_LIMITS,
    private now: () => number = Date.now,
  ) {}

  /** May this tenant make a model call of about `estTokens`? Counts the request when it is admitted. */
  admit(tenantId: string, estTokens = 0): Admission {
    const t = this.now()
    const recent = (this.reqs.get(tenantId) ?? []).filter((x) => x > t - 60_000)
    if (recent.length >= this.limits.requestsPerMinute) {
      this.reqs.set(tenantId, recent)
      count('gateway.rate_limited')
      return { ok: false, code: 'rate_limited', retryAfterMs: Math.max(0, recent[0] + 60_000 - t) }
    }
    const used = (this.tokens.get(tenantId) ?? []).filter((x) => x.at > t - 3_600_000)
    this.tokens.set(tenantId, used)
    const spent = used.reduce((a, b) => a + b.n, 0)
    if (spent + estTokens > this.limits.tokensPerHour) {
      count('gateway.budget_exhausted')
      return { ok: false, code: 'budget_exhausted', retryAfterMs: used.length ? Math.max(0, used[0].at + 3_600_000 - t) : 60_000 }
    }
    recent.push(t)
    this.reqs.set(tenantId, recent)
    if (this.reqs.size > 5000) for (const [k, v] of this.reqs) if (!v.some((x) => x > t - 60_000)) this.reqs.delete(k)
    return { ok: true }
  }

  /** charge actual usage against the tenant's rolling budget */
  charge(tenantId: string, tokens: number) {
    if (tokens <= 0) return
    const list = this.tokens.get(tenantId) ?? []
    list.push({ at: this.now(), n: tokens })
    this.tokens.set(tenantId, list)
  }

  spent(tenantId: string): number {
    const t = this.now()
    return (this.tokens.get(tenantId) ?? []).filter((x) => x.at > t - 3_600_000).reduce((a, b) => a + b.n, 0)
  }

  /**
   * Run one model call through the gateway. `fn` gets an instrumented fetch to pass to the model client; the answer text is
   * used to estimate output tokens. Throws whatever `fn` throws (after recording the failure).
   */
  async call<T>(meta: { tenantId: string; model: string; promptText: string }, fn: (f: typeof fetch) => Promise<T>, textOf: (r: T) => string, base: typeof fetch = fetch): Promise<{ result: T; metrics: CallMetrics }> {
    const t0 = this.now()
    const inst = instrumentedFetch(base, t0)
    const tokensIn = estimateTokens(meta.promptText)
    try {
      const result = await fn(inst.fetch)
      const latencyMs = this.now() - t0
      const tokensOut = estimateTokens(textOf(result))
      this.charge(meta.tenantId, tokensIn + tokensOut)
      const model = inst.stats.model ?? meta.model
      recordModel(model)
      recordStage('llm', latencyMs)
      recordStage('ttft', inst.stats.firstByteMs ?? latencyMs)
      count('gateway.calls')
      return { result, metrics: { model, latencyMs, ttftMs: inst.stats.firstByteMs ?? latencyMs, tokensIn, tokensOut, cacheHit: false, attempts: inst.stats.attempts } }
    } catch (e) {
      count('gateway.errors')
      recordStage('llm_failed', this.now() - t0)
      this.charge(meta.tenantId, tokensIn)
      throw e
    }
  }
}

/** one gateway per isolate: budgets only work when requests add up */
export const geniGateway = new AiGateway()

/** the audit row, written in the background and scoped by the repo's verified principal */
export function auditInBackground(repo: MemoryRepo | null, entry: AuditEntry): void {
  if (!repo?.enabled) return
  runInBackground('audit', () => repo.audit(entry))
}
