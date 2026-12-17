import type { z } from 'zod'
import { mapLimit } from '#/lib/batch'

/**
 * The ReAct loop: Reason, Act, Observe, repeat. The model never "answers in text and hopes"; each turn it either asks for tool calls or
 * gives its final result. The application runs the calls deterministically (arguments validated against each tool's schema first),
 * feeds the results back as observations, and the model decides what comes next. The loop is bounded:
 *   - a hard step limit (circuit breaker), so a confused model cannot spend credits forever;
 *   - a repeated identical call is answered from memory and, if it keeps happening, stops the loop;
 *   - invalid arguments are returned to the model as an observation so it can correct itself (self-reflection), not thrown away;
 *   - independent read-only calls in one turn run in parallel;
 *   - a tool that is not read-only is NEVER run by the loop unless it is explicitly allowed: it becomes a proposal.
 */
export interface Message { role: 'user' | 'assistant' | 'tool'; content: string }
export interface ToolSpec<A = any> {
  name: string
  description: string
  schema: z.ZodType<A>
  readOnly: boolean
  run: (args: A) => Promise<unknown> | unknown
}
export interface ModelCall { id?: string; name: string; args: unknown }
export interface ModelTurn { thought?: string; calls?: ModelCall[]; final?: unknown }

export interface ReActStep { step: number; thought?: string; calls: { name: string; args: unknown; ok: boolean; ms: number; result?: unknown; error?: string; cached?: boolean; proposed?: boolean }[] }
export interface ReActResult { status: 'final' | 'max_steps' | 'loop_detected' | 'aborted' | 'model_error'; final?: unknown; steps: ReActStep[]; proposals: ModelCall[]; error?: string }

export interface ReActOptions {
  model: (messages: Message[], step: number) => Promise<ModelTurn>
  tools: readonly ToolSpec[]
  messages: Message[]
  maxSteps?: number
  maxParallel?: number
  maxObservationChars?: number
  allowWrites?: boolean
  signal?: AbortSignal
  /** live progress for the activity view: one event per phase */
  onEvent?: (e: { step: number; phase: 'reason' | 'act' | 'observe'; tool?: string; ms?: number; note?: string }) => void
}

const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x))
const clip = (v: unknown, n: number): string => { const s = typeof v === 'string' ? v : (stable(v) ?? 'null'); return s.length > n ? `${s.slice(0, n)}... [cut: ${s.length - n} more characters]` : s }

export async function runReAct(o: ReActOptions): Promise<ReActResult> {
  const max = o.maxSteps ?? 6
  const lim = o.maxObservationChars ?? 3000
  const messages = [...o.messages]
  const steps: ReActStep[] = []
  const proposals: ModelCall[] = []
  const seen = new Map<string, unknown>()
  let repeats = 0
  const byName = new Map(o.tools.map((t) => [t.name, t]))

  for (let step = 1; step <= max; step++) {
    if (o.signal?.aborted) return { status: 'aborted', steps, proposals }
    o.onEvent?.({ step, phase: 'reason' })
    const t0 = Date.now()
    let turn: ModelTurn
    try { turn = await o.model(messages, step) } catch (e) { return { status: 'model_error', steps, proposals, error: e instanceof Error ? e.message : 'the model failed' } }
    o.onEvent?.({ step, phase: 'reason', ms: Date.now() - t0, note: turn.thought })
    const calls = turn.calls ?? []
    if (!calls.length) {
      if (turn.final !== undefined) return { status: 'final', final: turn.final, steps, proposals }
      return { status: 'model_error', steps, proposals, error: 'the model returned neither a tool call nor a result' }
    }

    // validate every call first, so one bad call does not hide the good ones
    type Plan = { call: ModelCall; tool?: ToolSpec; args?: unknown; key: string; error?: string }
    const plans: Plan[] = calls.slice(0, 8).map((call): Plan => {
      const tool = byName.get(call.name)
      const key = `${call.name}:${stable(call.args ?? {})}`
      if (!tool) return { call, key, error: `There is no tool called "${call.name}". Available: ${[...byName.keys()].join(', ')}.` }
      const parsed = tool.schema.safeParse(call.args ?? {})
      if (!parsed.success) return { call, tool, key, error: `Invalid arguments for ${tool.name}: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'args'}: ${i.message}`).join('; ')}. Call it again with corrected arguments.` }
      return { call, tool, args: parsed.data, key }
    })

    const record: ReActStep = { step, thought: turn.thought, calls: [] }
    const results = await mapLimit(plans, o.maxParallel ?? 4, async (p) => {
      const started = Date.now()
      if (p.error) return { p, ok: false, error: p.error, ms: 0 }
      if (seen.has(p.key)) return { p, ok: true, result: seen.get(p.key), cached: true, ms: 0 }
      if (!p.tool!.readOnly && !o.allowWrites) return { p, ok: true, proposed: true, ms: 0 }
      o.onEvent?.({ step, phase: 'act', tool: p.tool!.name })
      try {
        const result = await p.tool!.run(p.args)
        seen.set(p.key, result)
        return { p, ok: true, result, ms: Date.now() - started }
      } catch (e) {
        return { p, ok: false, error: e instanceof Error ? e.message : 'the tool failed', ms: Date.now() - started }
      }
    })

    const lines: string[] = []
    let allCached = true
    for (const r of results) {
      const x = r.status === 'fulfilled' ? r.value : { p: plans[0], ok: false as const, error: 'the tool failed', ms: 0 }
      const view = { name: x.p.call.name, args: x.p.call.args ?? {}, ok: x.ok, ms: x.ms, ...('cached' in x && x.cached ? { cached: true } : {}), ...('proposed' in x && x.proposed ? { proposed: true } : {}), ...(x.ok && 'result' in x ? { result: x.result } : {}), ...(!x.ok ? { error: x.error } : {}) }
      record.calls.push(view)
      if (!('cached' in x && x.cached)) allCached = false
      if ('proposed' in x && x.proposed) { proposals.push(x.p.call); lines.push(`${x.p.call.name}: not run (it changes things); recorded as a proposal for approval.`) }
      else if (x.ok && 'cached' in x && x.cached) lines.push(`${x.p.call.name}: you already called this with the same arguments; the result has not changed: ${clip(x.result, lim)}`)
      else if (x.ok) lines.push(`${x.p.call.name} -> ${clip('result' in x ? x.result : null, lim)}`)
      else lines.push(`${x.p.call.name} FAILED: ${x.error}`)
      o.onEvent?.({ step, phase: 'observe', tool: x.p.call.name, ms: x.ms })
    }
    steps.push(record)
    repeats = allCached ? repeats + 1 : 0
    if (repeats >= 2) return { status: 'loop_detected', steps, proposals }
    messages.push({ role: 'assistant', content: clip({ thought: turn.thought, calls: calls.slice(0, 8) }, 1500) }, { role: 'tool', content: lines.join('\n') })
    if (turn.final !== undefined) return { status: 'final', final: turn.final, steps, proposals }
  }
  return { status: 'max_steps', steps, proposals }
}
