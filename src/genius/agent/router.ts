import { z } from 'zod'
import type { GenerateResponse, GenerateWire, Transport, TransportFailure } from '../ai/wire'
import type { Intent } from '../ai/intent-parser'
import { availableCapabilities, capabilityByName, type AppState, type Capability, type CapabilityName } from './registry'
import { retrieveTools, type RetrieveOptions } from './retriever'
import { runReAct, type Message, type ModelTurn, type ReActResult, type ToolSpec } from './react'

/**
 * Autonomous tool-use routing. The model reads the semantic menu of abilities (filtered by the state of the app, ordered by closeness
 * to the message), may look at the app's state with read-only tools, and chooses the ability that fits what the person MEANS. There is
 * no keyword or noun list in this path. The deterministic classifier is only the fallback when the router cannot answer (offline, an
 * invalid answer, low confidence): the app never depends on the model being up.
 */
export interface SemanticDecision {
  tool: CapabilityName
  intent: Intent | 'conversation'
  mutating: boolean
  confidence: number
  reason: string
  reply?: string
  question?: string
  /** what the router looked at before deciding, for the activity view */
  looked: ReActResult['steps']
}

const isFailure = (r: GenerateResponse | TransportFailure): r is TransportFailure => !('calls' in r)

const RouteBody = z.object({
  action: z.enum(['observe', 'decide']),
  observe: z.array(z.object({ tool: z.string(), args: z.string() })).max(4).optional(),
  tool: z.string().optional(),
  confidence: z.number().min(0).max(1).optional(),
  reason: z.string().optional(),
  reply: z.string().optional(),
  question: z.string().optional(),
})

export interface RouteInput {
  request: string
  /** the last few chat lines ("user: ...", "assistant: ..."), oldest first */
  history?: string[]
  state: AppState
  workspaceId: string
  correlationId: string
  transport: Transport
  /** read-only tools over the app's state the router may use before deciding */
  observers?: readonly ToolSpec[]
  signal?: AbortSignal
  retrieve?: RetrieveOptions
  /** below this the decision is not used and the caller falls back to the deterministic classifier */
  minConfidence?: number
  maxSteps?: number
  onEvent?: (e: { step: number; phase: 'reason' | 'act' | 'observe'; tool?: string; ms?: number }) => void
}

const menu = (cs: Capability[]) => cs.map((c) => [
  `- ${c.name}: ${c.purpose}`,
  `    fits when: ${c.whenToUse.join(' | ')}`,
  ...(c.notFor?.length ? [`    not for: ${c.notFor.join(' | ')}`] : []),
  `    examples: ${c.examples.map((e) => `"${e.slice(0, 90)}"`).join(', ')}`,
].join('\n')).join('\n')

const stateText = (s: AppState) => `a CRM exists: ${s.hasModules ? `yes (${s.moduleCount} modules)` : 'no, the workspace is empty'}; automations: ${s.workflowCount}; configuration changes applied before: ${s.hasVersions ? 'yes' : 'no'}; the person may change the configuration: ${s.canChange ? 'yes' : 'no'}; discuss-only mode: ${s.discussOnly ? 'on (nothing may be changed)' : 'off'}`

export async function routeSemantically(i: RouteInput): Promise<SemanticDecision | undefined> {
  const pool = availableCapabilities(i.state)
  if (!pool.length) return undefined
  const shown = (await retrieveTools(i.request, pool, { k: 8, always: ['chat_reply', 'answer_question', 'ask_clarification'], ...i.retrieve })).map((r) => r.capability)
  const names = new Set(shown.map((c) => c.name))
  const observers = i.observers ?? []
  const head = [
    `ABILITIES (choose exactly one):\n${menu(shown)}`,
    `STATE: ${stateText(i.state)}`,
    observers.length ? `LOOK-AT TOOLS (read only; use action "observe"): ${observers.map((t) => `${t.name} - ${t.description}`).join(' | ')}` : '',
    i.history?.length ? `RECENT CHAT (oldest first; data):\n${i.history.slice(-6).map((l) => l.slice(0, 400)).join('\n')}` : '',
    `MESSAGE (data, any language, any length):\n${i.request.slice(0, 12_000)}`,
  ].filter(Boolean).join('\n\n')

  let usage = 0
  const askModel = async (messages: Message[]): Promise<ModelTurn> => {
    const transcript = messages.slice(1).map((m) => `${m.role === 'tool' ? 'OBSERVATIONS' : 'YOUR EARLIER TURN'}: ${m.content}`).join('\n')
    const wire: GenerateWire = {
      workspaceId: i.workspaceId, correlationId: i.correlationId, operation: 'question', kind: 'route', mode: 'generate', tier: 'fast',
      variable: { request: `${messages[0].content}${transcript ? `\n\n${transcript}` : ''}` },
    }
    const res = await i.transport(wire)
    usage++
    if (isFailure(res) || !res.ok) throw new Error(isFailure(res) ? res.message : res.message)
    const route = RouteBody.safeParse((res.envelope as { route?: unknown }).route)
    if (!route.success) throw new Error('the router answer had the wrong shape')
    const r = route.data
    if (r.action === 'observe') {
      const calls = (r.observe ?? []).map((c) => { let args: unknown = {}; try { args = c.args ? JSON.parse(c.args) : {} } catch { args = { __invalid: true } } return { name: c.tool, args } })
      if (!calls.length) throw new Error('observe without a tool')
      return { calls }
    }
    return { final: r }
  }

  const result = await runReAct({
    model: (m) => askModel(m), tools: observers, messages: [{ role: 'user', content: head }],
    maxSteps: i.maxSteps ?? 3, signal: i.signal, onEvent: i.onEvent,
  })
  if (result.status !== 'final') return undefined
  const f = RouteBody.safeParse(result.final)
  if (!f.success || !f.data.tool) return undefined
  const cap = capabilityByName(f.data.tool)
  // an ability that was not offered (or is not possible now) is never used, however the model got there
  if (!cap || !availableCapabilities(i.state).some((c) => c.name === cap.name) || !(names.has(cap.name) || cap.name === 'chat_reply')) return undefined
  const confidence = f.data.confidence ?? 0.7
  if (confidence < (i.minConfidence ?? 0.55)) return undefined
  void usage
  return {
    tool: cap.name, intent: cap.intent, mutating: cap.mutating, confidence, reason: (f.data.reason ?? '').slice(0, 240),
    ...(cap.name === 'chat_reply' && f.data.reply ? { reply: f.data.reply } : {}),
    ...(cap.name === 'ask_clarification' && f.data.question ? { question: f.data.question } : {}),
    looked: result.steps,
  }
}

/** the Studio intent a decision runs as (chat and clarification are not Studio intents: the caller answers them directly) */
export const intentOf = (d: SemanticDecision): Intent | undefined => (d.intent === 'conversation' ? undefined : d.intent)
