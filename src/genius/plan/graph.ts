import { Annotation, END, MemorySaver, START, StateGraph } from '@langchain/langgraph'
import type { BaseCheckpointSaver } from '@langchain/langgraph'
import { type Intent } from '#/genius/ai/intent-parser'
import { classifyTurn, type TurnKind } from '#/genius/intelligence/conversationGate'
import { decompose, isPlanTask } from '#/genius/core/decompose'
import { classifyCapability, isReadCapability, type Capability, type CapabilityAgents } from './capabilities'
import { executePlan, report, validatePlan, type ActionResult, type LifecycleState, type PlannedAction } from './dag'

/**
 * Request graph. Deterministic transitions around the existing parseIntent. The graph decides routing only: planning is
 * injected, and every mutation goes through `deps.run`, the existing TypeScript services, after authorization.
 * Mutating plans pause for approval (interrupt-free: a checkpointed `awaiting_approval` state resumed by a second invoke).
 */
export type Route = 'conversation' | 'read' | 'write'

export interface GraphDeps {
  /** Discuss Only: a requested change is explained, never planned or executed */
  discussOnly?: boolean
  /** the caller is approving operations the user already reviewed: routing is not re-decided from the message text */
  forceWrite?: boolean
  hasModules: boolean
  knownNames?: string[]
  /** earlier chat lines ("user: ..." / "assistant: ..."): part of how the turn is routed, not only of how an operation is proposed */
  history?: string[]
  /** answers a conversational turn (no CRM read, no plan). Without it a conversational turn ends with an empty response for the caller's own answer path. */
  converse?: (request: string, history: string[]) => Promise<string>
  /**
   * Capability agents (Analyze / Test / Verify / Summary / Analytics / Report / Full report read-only; Update and Struct plan
   * through make_plan; Integration checks connection and scopes first). Without them, routing is exactly read | write.
   */
  capabilities?: CapabilityAgents
  plan: (request: string, intent: Intent, capability?: Capability) => Promise<PlannedAction[]>
  read: (request: string) => Promise<string>
  authorize?: (a: PlannedAction) => boolean
  run?: (a: PlannedAction, upstream: Record<string, unknown>) => Promise<unknown>
  verify?: (a: PlannedAction, output: unknown) => Promise<boolean>
  /** Replaces the built-in in-process executor: persisted grant, selected runtime, per-action results. */
  execute?: (actions: PlannedAction[]) => Promise<{ results: ActionResult[]; lifecycle?: LifecycleState; text?: string }>
}

const State = Annotation.Root({
  request: Annotation<string>(),
  approved: Annotation<boolean>(),
  intent: Annotation<Intent | undefined>(),
  kind: Annotation<TurnKind | undefined>(),
  /** a deterministic reply (small talk, one clarifying question): the graph ends here without reading CRM data or planning */
  quick: Annotation<string | undefined>(),
  suppressed: Annotation<boolean | undefined>(),
  route: Annotation<Route | undefined>(),
  actions: Annotation<PlannedAction[]>(),
  results: Annotation<ActionResult[]>(),
  lifecycle: Annotation<LifecycleState>(),
  response: Annotation<string>(),
  capability: Annotation<Capability | undefined>(),
})
type S = typeof State.State

export function buildGenius(deps: GraphDeps, checkpointer: BaseCheckpointSaver = new MemorySaver()) {
  const g = new StateGraph(State)
    .addNode('classify', (s: S) => {
      if (deps.forceWrite) {
        // approving reviewed operations: routing is not re-decided, but an integration action is checked again before it runs
        const capability = deps.capabilities?.integration?.detect(s.request) ? ('integration' as Capability) : undefined
        return { intent: 'modify' as Intent, kind: 'modify' as TurnKind, suppressed: undefined, quick: undefined, response: '', route: 'write' as Route, capability }
      }
      const t = classifyTurn(s.request, { discussOnly: deps.discussOnly, hasModules: deps.hasModules, knownNames: deps.knownNames, history: deps.history })
      const quick = t.reply ?? (t.kind === 'ambiguous' ? t.clarify : undefined)
      let capability = deps.capabilities && !quick ? classifyCapability(s.request, { mutating: t.mutating, kind: t.kind }) : undefined
      // Discuss Only: a change is explained, never planned, so only the read-only capabilities apply
      if (deps.discussOnly && capability && !isReadCapability(capability)) capability = undefined
      // one request that asks for changes AND for reading/verifying/reporting is a compound request for Genius Core: the changes are planned (and approved), the read agents work on the result. It is never answered by the read agent alone.
      if (isReadCapability(capability) && t.mutating && !deps.discussOnly && decompose(s.request).some(isPlanTask)) capability = undefined
      if (capability === 'integration' && !deps.capabilities?.integration) capability = undefined
      // conversation stays conversation: with no capability agent asked for, it is never answered by a CRM read or handed to the planner
      if (!capability && t.route !== 'write' && t.route !== 'read') return { intent: 'question' as Intent, kind: t.kind, suppressed: t.suppressed, quick, response: quick ?? '', route: 'conversation' as Route, capability: undefined }
      const route: Route = isReadCapability(capability) ? 'read' : capability ? 'write' : t.mutating ? 'write' : 'read'
      return { intent: (route === 'write' ? 'modify' : 'question') as Intent, kind: t.kind, suppressed: t.suppressed, quick, response: quick ?? '', route, capability }
    })
    .addNode('converse', async (s: S) => ({ response: s.response || (deps.converse ? await deps.converse(s.request, deps.history ?? []) : ''), lifecycle: 'applied' as LifecycleState }))
    .addNode('read_data', async (s: S) => ({ response: await deps.read(s.request), lifecycle: 'applied' as LifecycleState }))
    // the read-only capability agents: Summary, Analytics, Report, Full report, Analyze, Test (dry run), Verify
    .addNode('capability_read', async (s: S) => {
      const r = await deps.capabilities!.read(s.capability as Parameters<CapabilityAgents['read']>[0], s.request)
      return { response: typeof r === 'string' ? r : r.text, lifecycle: 'applied' as LifecycleState }
    })
    // the Integration agent: nothing is planned (or executed) unless the connection is live and holds the scopes the action needs
    .addNode('integration_check', async (s: S) => {
      const ia = deps.capabilities!.integration!
      const need = ia.detect(s.request)
      if (!need) return { lifecycle: 'blocked' as LifecycleState, response: 'Which integration should I use? Nothing was changed.' }
      const st = await ia.check(need)
      if (!st.connected) return { lifecycle: 'blocked' as LifecycleState, response: `${need.provider} is not connected (status: ${st.status}). Connect it on the Integrations page first. Nothing was changed.` }
      if (st.missingScopes.length) return { lifecycle: 'blocked' as LifecycleState, response: `${need.provider} is connected but is missing the permission${st.missingScopes.length === 1 ? '' : 's'} ${st.missingScopes.join(', ')}. Reconnect it with ${st.missingScopes.length === 1 ? 'that scope' : 'those scopes'}. Nothing was changed.` }
      return { lifecycle: 'planned' as LifecycleState }
    })
    .addNode('make_plan', async (s: S) => {
      const actions = await deps.plan(s.request, s.intent!, s.capability)
      validatePlan(actions)
      return { actions, lifecycle: 'planned' as LifecycleState }
    })
    .addNode('await_approval', (s: S) => ({
      lifecycle: 'awaiting_approval' as LifecycleState,
      response: `Plan ready with ${s.actions.length} actions. Nothing has been changed. Approve to apply.`,
    }))
    .addNode('execute', async (s: S) => {
      if (deps.execute) {
        const x = await deps.execute(s.actions)
        const r = report(s.actions, x.results)
        return { results: x.results, lifecycle: x.lifecycle ?? r.state, response: x.text ?? r.text }
      }
      const results = await executePlan(s.actions, { run: deps.run!, verify: deps.verify, authorize: deps.authorize })
      const r = report(s.actions, results)
      const ok = results.every((x) => x.status === 'done')
      return { results, lifecycle: (ok ? 'applied' : r.state) as LifecycleState, response: r.text }
    })
    .addEdge(START, 'classify')
    .addConditionalEdges('classify', (s: S) => (s.quick ? 'stop' : s.route === 'conversation' ? 'converse' : isReadCapability(s.capability) ? 'capability' : s.capability === 'integration' ? 'integration' : s.route === 'read' ? 'read' : 'plan'),
      { stop: END, converse: 'converse', read: 'read_data', plan: 'make_plan', capability: 'capability_read', integration: 'integration_check' })
    .addConditionalEdges('integration_check', (s: S) => (s.lifecycle === 'blocked' ? 'stop' : 'plan'), { stop: END, plan: 'make_plan' })
    .addConditionalEdges('make_plan', (s: S) => (s.approved ? 'execute' : 'await_approval'), { execute: 'execute', await_approval: 'await_approval' })
    .addEdge('converse', END)
    .addEdge('read_data', END)
    .addEdge('capability_read', END)
    .addEdge('await_approval', END)
    .addEdge('execute', END)
  return g.compile({ checkpointer })
}
