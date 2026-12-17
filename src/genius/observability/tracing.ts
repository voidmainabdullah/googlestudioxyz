/**
 * Tracing for Genius, in the shape Langfuse ingests (POST {base}/api/public/ingestion, a batch of trace / span / generation / score
 * events). The tracer is the one interface the rest of Genius uses; where events go is a sink, so any OpenTelemetry-style backend can be
 * added without touching the callers.
 *
 * Privacy follows the existing AI log rules: prompts, request text, record data, e-mails and phone numbers are NOT sent. Inputs and
 * outputs are reduced to their size and a short hash unless content capture is switched on explicitly (LANGFUSE_CAPTURE_CONTENT=1),
 * and even then e-mail addresses and phone numbers are masked. Tracing can never break or slow a request: sinks run after the answer
 * is ready (`flush`), and any sink error is swallowed.
 */
export type Level = 'DEBUG' | 'DEFAULT' | 'WARNING' | 'ERROR'
export interface TraceEvent { id: string; type: 'trace-create' | 'span-create' | 'span-update' | 'generation-create' | 'generation-update' | 'score-create' | 'event-create'; timestamp: string; body: Record<string, unknown> }
export type Sink = (events: TraceEvent[]) => Promise<void> | void

const rand = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`)

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const PHONE = /\+?\d[\d\s().-]{7,}\d/g
export const mask = (s: string) => s.replace(EMAIL, '[email]').replace(PHONE, '[phone]')

/** a short stable hash (not cryptographic): enough to tell two identical inputs apart in a dashboard without revealing them */
const hash = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36) }

export const redact = (v: unknown, capture: boolean): unknown => {
  if (v === undefined || v === null) return undefined
  const text = typeof v === 'string' ? v : JSON.stringify(v)
  if (!capture) return { redacted: true, chars: text.length, hash: hash(text) }
  const m = mask(text)
  return m.length > 4000 ? `${m.slice(0, 4000)}...` : m
}

export interface SpanHandle {
  readonly id: string
  span(name: string, input?: unknown, meta?: Record<string, unknown>): SpanHandle
  generation(name: string, g: { model?: string; input?: unknown; metadata?: Record<string, unknown> }): GenerationHandle
  event(name: string, meta?: Record<string, unknown>, level?: Level): void
  end(r?: { output?: unknown; level?: Level; statusMessage?: string; metadata?: Record<string, unknown> }): void
}
export interface GenerationHandle { end(r?: { output?: unknown; usage?: { input?: number; output?: number; cached?: number }; level?: Level; statusMessage?: string }): void }
export interface TraceHandle extends SpanHandle {
  score(name: string, value: number, comment?: string): void
  update(meta: Record<string, unknown>): void
}
export interface Tracer {
  trace(name: string, o?: { tenantId?: string; userId?: string; sessionId?: string; metadata?: Record<string, unknown>; tags?: string[] }): TraceHandle
  /** send what has been recorded; never throws */
  flush(): Promise<void>
}

export interface TracerOptions { sink: Sink; captureContent?: boolean; now?: () => Date; release?: string }

export function createTracer(opts: TracerOptions): Tracer {
  const now = opts.now ?? (() => new Date())
  const capture = !!opts.captureContent
  let queue: TraceEvent[] = []
  const emit = (type: TraceEvent['type'], body: Record<string, unknown>, id = rand()) => { queue.push({ id, type, timestamp: now().toISOString(), body }) }

  const spanHandle = (traceId: string, parentId: string | undefined, name: string, input: unknown, metadata?: Record<string, unknown>): SpanHandle => {
    const id = rand()
    const started = now()
    emit('span-create', { id, traceId, ...(parentId ? { parentObservationId: parentId } : {}), name, startTime: started.toISOString(), input: redact(input, capture), ...(metadata ? { metadata } : {}) })
    let ended = false
    return {
      id,
      span: (n, i, m) => spanHandle(traceId, id, n, i, m),
      generation: (n, g) => {
        const gid = rand()
        const t0 = now()
        emit('generation-create', { id: gid, traceId, parentObservationId: id, name: n, startTime: t0.toISOString(), ...(g.model ? { model: g.model } : {}), input: redact(g.input, capture), ...(g.metadata ? { metadata: g.metadata } : {}) })
        return {
          end: (r) => emit('generation-update', {
            id: gid, traceId, endTime: now().toISOString(), output: redact(r?.output, capture), level: r?.level ?? 'DEFAULT', ...(r?.statusMessage ? { statusMessage: mask(r.statusMessage).slice(0, 300) } : {}),
            ...(r?.usage ? { usage: { input: r.usage.input, output: r.usage.output, unit: 'TOKENS' }, ...(r.usage.cached !== undefined ? { metadata: { cachedTokens: r.usage.cached } } : {}) } : {}),
          }),
        }
      },
      event: (n, m, level) => emit('event-create', { id: rand(), traceId, parentObservationId: id, name: n, startTime: now().toISOString(), level: level ?? 'DEFAULT', ...(m ? { metadata: m } : {}) }),
      end: (r) => {
        if (ended) return
        ended = true
        emit('span-update', { id, traceId, endTime: now().toISOString(), output: redact(r?.output, capture), level: r?.level ?? 'DEFAULT', ...(r?.statusMessage ? { statusMessage: mask(r.statusMessage).slice(0, 300) } : {}), ...(r?.metadata ? { metadata: r.metadata } : {}) })
      },
    }
  }

  return {
    trace(name, o = {}) {
      const traceId = rand()
      emit('trace-create', { id: traceId, name, timestamp: now().toISOString(), ...(o.userId ? { userId: o.userId } : {}), ...(o.sessionId ? { sessionId: o.sessionId } : {}), ...(opts.release ? { release: opts.release } : {}), ...(o.tags ? { tags: o.tags } : {}), metadata: { ...(o.tenantId ? { tenantId: o.tenantId } : {}), ...o.metadata } })
      const root = spanHandle(traceId, undefined, name, undefined)
      return {
        ...root,
        score: (n, value, comment) => emit('score-create', { id: rand(), traceId, name: n, value, ...(comment ? { comment: mask(comment).slice(0, 300) } : {}) }),
        update: (meta) => emit('trace-create', { id: traceId, metadata: meta }),
      }
    },
    async flush() {
      if (!queue.length) return
      const batch = queue
      queue = []
      try { await opts.sink(batch) } catch { /* tracing must never break a request */ }
    },
  }
}

export const noopTracer: Tracer = createTracer({ sink: () => undefined })

/** records everything in memory (tests, local debugging) */
export function memorySink() {
  const events: TraceEvent[] = []
  return { events, sink: ((e) => { events.push(...e) }) as Sink }
}

/** one JSON line per event in the server log */
export const consoleSink: Sink = (events) => { for (const e of events) console.log(`[genius-trace] ${JSON.stringify(e)}`) }

/** Langfuse's batch ingestion endpoint. Credentials go only in the Authorization header. */
export function langfuseSink(c: { baseUrl: string; publicKey: string; secretKey: string; fetch?: typeof fetch; timeoutMs?: number }): Sink {
  const url = `${c.baseUrl.replace(/\/+$/, '')}/api/public/ingestion`
  const auth = `Basic ${btoa(`${c.publicKey}:${c.secretKey}`)}`
  const f = c.fetch ?? fetch
  return async (events) => {
    for (let i = 0; i < events.length; i += 100) {
      const ctl = typeof AbortController !== 'undefined' ? new AbortController() : undefined
      const t = ctl ? setTimeout(() => ctl.abort(), c.timeoutMs ?? 4000) : undefined
      try {
        await f(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: auth }, body: JSON.stringify({ batch: events.slice(i, i + 100), metadata: { sdk: 'genius-tracing', version: 1 } }), signal: ctl?.signal })
      } finally { if (t) clearTimeout(t) }
    }
  }
}

/** Langfuse when LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are set (LANGFUSE_BASE_URL defaults to the EU cloud), otherwise nothing is sent. */
export function tracerFromEnv(env: Record<string, string | undefined>, fetchImpl?: typeof fetch): Tracer {
  const pub = (env.LANGFUSE_PUBLIC_KEY ?? '').trim(), secret = (env.LANGFUSE_SECRET_KEY ?? '').trim()
  if (!pub || !secret) return noopTracer
  return createTracer({
    sink: langfuseSink({ baseUrl: (env.LANGFUSE_BASE_URL ?? '').trim() || 'https://cloud.langfuse.com', publicKey: pub, secretKey: secret, fetch: fetchImpl }),
    captureContent: env.LANGFUSE_CAPTURE_CONTENT === '1', release: env.LANGFUSE_RELEASE,
  })
}

/** run `fn` inside a span: ended with ok or ERROR, the error is rethrown unchanged */
export async function inSpan<T>(parent: SpanHandle | undefined, name: string, fn: (s: SpanHandle | undefined) => Promise<T>, input?: unknown): Promise<T> {
  const s = parent?.span(name, input)
  try {
    const r = await fn(s)
    s?.end()
    return r
  } catch (e) {
    s?.end({ level: 'ERROR', statusMessage: e instanceof Error ? e.message : 'error' })
    throw e
  }
}
