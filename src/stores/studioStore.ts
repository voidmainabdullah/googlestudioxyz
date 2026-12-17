import type { Module } from '#/types'
import { operateWithModel, runPlan, OPERATION_WORDS, type OperatePlan } from '#/genius/service/operate'
import { toCanonical } from '#/genius/ai/multilingual'
import { extractWithModel, looksStructured } from '#/genius/service/extractData'
import { newCorrelationId } from '#/genius/ai/observability'
import { confirmBulkDraft, decideField, draftBulk, findMention, undecided, type BulkDraft } from '#/genius/service/bulkDraft'
import { confirmRecordDraft, draftRecord, type RecordDraft } from '#/genius/service/recordDraft'
import { create } from 'zustand'
import type { ID } from '#/types'
import type { Question } from '#/genius/blueprint/schema'
import { autoAnswer, autoAnswerConfigure } from '#/genius/ai/auto-answer'
import { confirmDraft, type ConfigDraft } from '#/genius/service/configure'
import { isDiscussion, runGenius, type RunOutput, type StepEvent } from '#/genius/service/run'
import { analyzeSpeechAct } from '#/genius/intelligence/speechAct'
import { classifyTurn } from '#/genius/intelligence/conversationGate'
import { asksForNewCrm, withNoChangeNote } from '#/genius/intelligence/claims'
import { executionFromConfig } from '#/genius/present/fromProposal'
import { buildLocalPresentation, wantedPresentation } from '#/genius/present/localData'
import { gateReply, gateTurn, WAITING, type GatePending } from '#/genius/intelligence/turnGate'
import { useConfigNav } from '#/stores/configNavStore'
import { useSelectionStore } from '#/stores/selectionStore'
import { saveConfig } from '#/engine/service'
import { useEngineStore } from '#/stores/engineStore'
import type { ConfigKind, DashboardBody } from '#/engine/schema'
import { useSettingsStore } from '#/stores/settingsStore'
import { httpTransport } from '#/genius/service/transport'
import type { ProjectDestination, QuestionAnswer } from '#/genius/state/types'
import { destinationFromAnswers, withoutDestination } from '#/genius/service/projectDestination'
import { uid } from '#/utils/id'
import { sound } from '#/utils/sound'
import { friendlyStatus } from '#/utils/activityText'
import { describeOmitted } from '#/genius/service/salvage'
import { decompose } from '#/genius/core/decompose'
import { routeSemantically, intentOf, type SemanticDecision } from '#/genius/agent/router'
import { stateObservers } from '#/genius/agent/observers'
import type { AppState } from '#/genius/agent/registry'
import { readConfig } from '#/genius/config/storePort'
import { currentActor } from '#/genius/service/builder'
import { can } from '#/genius/permissions/policy'
import { agentById } from '#/genius/core/roster'
import type { Blueprint } from '#/genius/blueprint/schema'
import type { GeniSelection } from '#/genius/selection'
import { useGeniusStore } from '#/genius/state/geniusStore'
import { approveOnServer, proposeOnServer, serverExecutionEnabled, serverPathUnavailable } from '#/genius/service/serverExec'
import { errorMessage } from '#/lib/api'
import { chipLabel, takeSelections } from '#/stores/studioSelectionStore'
import { learnFromAction } from '#/genius/state/aiMemoryStore'
import { useModuleStore as modulesNow } from '#/stores/moduleStore'
import type { StepResult } from '#/genius/service/operate'

const moduleNamed = (id: ID | undefined) => {
  const m = id ? modulesNow.getState().modules.find((x) => x.id === id) : undefined
  return m ? [{ name: m.name }] : []
}

/** what a confirmed plan teaches the AI memory: the modules it touched, the meeting settings and the people it wrote to */
function learnFromPlan(ws: ID, p: OperatePlan, results: StepResult[]) {
  const okSteps = p.steps.filter((_, i) => results[i]?.ok)
  const meeting = okSteps.find((s) => s.kind === 'meeting')
  learnFromAction(ws, {
    request: p.request,
    modules: okSteps.flatMap((s) => ('moduleName' in s && s.moduleName ? [{ name: s.moduleName }] : [])),
    meeting: meeting?.kind === 'meeting' ? { provider: meeting.provider || undefined, timezone: meeting.timezone, attendee: meeting.attendee } : undefined,
    emails: okSteps.flatMap((s) => (s.kind === 'email' ? [{ to: s.to }] : [])),
  })
}

/**
 * The conversation of GeniCRM Studio, per workspace. Every line of progress, every question and every answer lives
 * here (and is drawn in the chat column); the preview panel only ever receives the finished design.
 */
export type ChatItem =
  /** `refs`: the labels of what the person pointed at in the preview with this message ("Field: Email") */
  | { id: string; kind: 'user'; text: string; refs?: string[] }
  | { id: string; kind: 'assistant'; text: string; tone?: 'error' | 'muted'; link?: ChatLink; /** typed presentation from the server (validated again before it is drawn) */ presentation?: unknown }
  | { id: string; kind: 'steps'; steps: StepEvent[]; running: boolean; startedAt: number; ms?: number; outcome?: TaskOutcome; result?: TaskResult }
  | { id: string; kind: 'qa'; title: string; pairs: { q: string; a: string; auto: boolean }[] }
  | { id: string; kind: 'published'; workspaceId: ID; name: string }
  /** a plan proposed by the server execution path: reviewed here, approved by hash, executed and read back by the server */
  | { id: string; kind: 'serverRun'; request: string; ops: unknown[]; planHash: string; lifecycle: string; response: string; actions: { id: string; type: string; dependsOn: string[]; status: string; error?: string }[]; runId?: string; busy?: boolean }

/** how a task ended: done, failed, cancelled by the person, or paused until they answer */
export type TaskOutcome = 'done' | 'failed' | 'cancelled' | 'waiting'
/** what a finished task produced, so the summary never claims more than happened */
export type TaskResult = 'answer' | 'draft' | 'applied' | 'plain'

/** a button under a chat line that opens the page where something was saved */
export interface ChatLink {
  label: string
  to: string
  tab?: 'calculations' | 'rules'
  moduleId?: string
  dashboardId?: string
}

export interface StudioSession {
  chat: ChatItem[]
  running: boolean
  /** a calculation / rule / dashboard drafted from words, waiting for Confirm, Edit or Cancel (nothing is saved yet) */
  config: ConfigDraft | null
  /** a record written from words ("add employee Abdullah"), waiting for Confirm or Cancel; nothing is saved yet */
  recordDraft?: RecordDraft | null
  /** loose data for a module the person named with /Module_Name, waiting for their decisions and Confirm */
  bulkDraft?: BulkDraft | null
  /** changes to records and emails decided from one instruction, waiting for Confirm */
  operatePlan?: OperatePlan | null
  /** the docked questions belong to a configure request (they are never answered by guessing) */
  configuring: boolean
  /** questions that are genuinely ambiguous and shown in the docked card */
  asking: Question[] | null
  /** answers the client already gave silently, sent together with the user's own */
  autoPending: QuestionAnswer[]
  request: string
  /** what was pointed at in the preview for the request above (kept for retries and for the rounds of questions) */
  selections?: GeniSelection[]
  proposalId?: string
  /** where the person chose to save the project being designed (kept while its draft is open, so refining it does not ask again) */
  destination?: ProjectDestination
  retryable: boolean
  /** the request of the task that is working now (the preview picks its wording from it) */
  working?: string
  /** the last finished task changed something the preview shows (build, dashboard, form, UI): the preview opens for it */
  previewHint?: number
  /** discuss-only mode: Genius explains and answers, but drafts, plans and changes nothing */
  discussOnly?: boolean
}

const EMPTY: StudioSession = { chat: [], running: false, config: null, configuring: false, asking: null, autoPending: [], request: '', retryable: false }

interface StudioState {
  sessions: Record<ID, StudioSession>
  patch: (ws: ID, p: Partial<StudioSession> | ((s: StudioSession) => Partial<StudioSession>)) => void
  push: (ws: ID, item: ChatItem) => void
  reset: (ws: ID) => void
}

export const useStudioStore = create<StudioState>((set) => ({
  sessions: {},
  patch: (ws, p) => set((s) => {
    const cur = s.sessions[ws] ?? EMPTY
    return { sessions: { ...s.sessions, [ws]: { ...cur, ...(typeof p === 'function' ? p(cur) : p) } } }
  }),
  push: (ws, item) => set((s) => {
    const cur = s.sessions[ws] ?? EMPTY
    return { sessions: { ...s.sessions, [ws]: { ...cur, chat: [...cur.chat, item] } } }
  }),
  reset: (ws) => set((s) => ({ sessions: { ...s.sessions, [ws]: { ...EMPTY } } })),
}))

export const useSession = (ws: ID): StudioSession => useStudioStore((s) => s.sessions[ws]) ?? EMPTY

const aborters = new Map<ID, AbortController>()

const MAX_AUTO_ROUNDS = 2

/** Does the request change what the preview shows (a build, dashboard, form, layout)? A plain question does not. */
export const affectsPreview = (request: string): boolean => !/^\s*(what|which|who|when|where|why|how|show me|tell me|explain|list)\b/i.test(request) && !/\?\s*$/.test(request)

/** What went wrong, in plain words: what could not be done, why, and what state any partial change is in. */
export function failureText(what: string, why: string, partial = 'Nothing was changed.'): string {
  const w = what.trim().replace(/\s+/g, ' ')
  const short = w.length > 90 ? `${w.slice(0, 87)}...` : w
  return `I could not complete this: “${short}”.\n\nWhy: ${why.replace(/[.\s]+$/, '')}.\n\nStatus of changes: ${partial}`
}

/**
 * The unpublished design the person is looking at, when a selection should apply to it. Only a design that is still waiting to be
 * published counts; a published project is changed through its saved modules (the selection's ids are the real ones there).
 */
export function refinableDesign(ws: ID): Blueprint | undefined {
  const id = useStudioStore.getState().sessions[ws]?.proposalId
  const p = id ? useGeniusStore.getState().proposals.find((x) => x.id === id) : undefined
  return p && p.kind === 'build' && p.blueprint && (p.state === 'draft' || p.state === 'validated') ? p.blueprint : undefined
}

/** a session draft stays confirmable by chat for this long; after that it needs a fresh request */
const STUDIO_DRAFT_TTL_MS = 30 * 60_000

type StudioPending = GatePending & { confirm: () => unknown; cancel: () => void }

/** Every draft of this session that is waiting for the person's Confirm, in the order they were made. */
function studioPending(ws: ID): StudioPending[] {
  const s = useStudioStore.getState().sessions[ws]
  if (!s) return []
  const now = Date.now()
  const live = (createdAt?: string) => {
    const at = Date.parse(createdAt ?? '') || now
    return { createdAt: new Date(at).toISOString(), expiresAt: new Date(at + STUDIO_DRAFT_TTL_MS).toISOString(), status: WAITING }
  }
  const out: StudioPending[] = []
  if (s.recordDraft?.status === 'draft') out.push({ id: 'record', operationId: 'record.create', summary: s.recordDraft.summary.slice(0, 160), keywords: [s.recordDraft.moduleName.toLowerCase(), 'record'], ...live(s.recordDraft.createdAt), confirm: () => confirmRecord(ws), cancel: () => cancelRecord(ws) })
  if (s.bulkDraft?.status === 'draft') out.push({ id: 'bulk', operationId: 'record.import', summary: `Add ${s.bulkDraft.rows.length} record${s.bulkDraft.rows.length === 1 ? '' : 's'} to ${s.bulkDraft.moduleName}`, keywords: [s.bulkDraft.moduleName.toLowerCase(), 'records'], ...live(), confirm: () => confirmBulk(ws), cancel: () => cancelBulk(ws) })
  if (s.operatePlan?.status === 'draft') out.push({ id: 'operate', operationId: 'record.update', summary: s.operatePlan.summary.slice(0, 160), keywords: ['plan', 'email', 'meeting'], ...live(), confirm: () => confirmOperate(ws), cancel: () => cancelOperate(ws) })
  if (s.config?.status === 'draft') out.push({ id: 'config', operationId: 'builder.configure', summary: s.config.summary.slice(0, 160), keywords: [s.config.kind, 'dashboard', 'rule', 'calculation'], ...live(), confirm: () => confirmConfig(ws), cancel: () => cancelConfig(ws) })
  return out
}

/**
 * Turn gate for the Studio chat, before any drafting or model call: "yes" / "haan" / "confirm" confirms exactly the one draft
 * that is waiting, "no" / "nahi" cancels it, and "Haan, lekin …" turns into a corrected request. Returns true when the turn was
 * handled here, a new request text for an amendment, or false to carry on as normal.
 */
async function gateStudioTurn(ws: ID, request: string): Promise<boolean | string> {
  const pending = studioPending(ws)
  const d = gateTurn(request, pending)
  if (d.kind === 'pass') return false
  const st = useStudioStore.getState()
  const reply = (text: string, tone?: 'error' | 'muted') => st.push(ws, { id: uid('chat'), kind: 'assistant', text, tone })
  if (d.kind === 'confirm') {
    await pending.find((p) => p.id === d.action.id)!.confirm()
    return true
  }
  if (d.kind === 'reject') {
    pending.find((p) => p.id === d.action.id)!.cancel()
    return true
  }
  if (d.kind === 'amend') {
    const p = pending.find((x) => x.id === d.action.id)!
    const before = st.sessions[ws]?.request ?? ''
    // the old draft (and its approval) is gone before the corrected one is made
    st.patch(ws, p.id === 'record' ? { recordDraft: null } : p.id === 'bulk' ? { bulkDraft: null } : p.id === 'operate' ? { operatePlan: null } : { config: null })
    return before ? `${before}. Change: ${d.amendment}` : d.amendment
  }
  if (d.kind === 'expired') pending.find((p) => p.id === d.action.id)?.cancel()
  reply(gateReply(d) ?? 'Nothing was changed.', 'muted')
  return true
}

export function setDiscussOnly(ws: ID, on: boolean) {
  useStudioStore.getState().patch(ws, { discussOnly: on })
}

/**
 * When the AI cannot answer a summary or report request, the figures are still computed from the records. They are shown with a plain
 * note that the AI's written overview is missing, so the person is never left with only an error for a question the data can answer.
 */
async function dataFallback(ws: ID, request: string, stepsId: string, update: ((fn: (i: Extract<ChatItem, { kind: 'steps' }>) => Extract<ChatItem, { kind: 'steps' }>) => void) | null): Promise<boolean> {
  const turn = classifyTurn(request)
  if (turn.kind !== 'read' && turn.kind !== 'analysis') return false
  const presentation = await localPresentation(ws, request, 'The AI could not write an overview just now. These figures are counted directly from your records.')
  if (!presentation) return false
  if (update) update((i) => ({ ...i, running: false, ms: Date.now() - i.startedAt, outcome: 'done' }))
  else endTask(ws, stepsId, 'done', 'answer')
  useStudioStore.getState().push(ws, { id: uid('chat'), kind: 'assistant', text: 'The AI could not write an overview just now. These figures are counted directly from your records.', presentation })
  useStudioStore.getState().patch(ws, { running: false, working: undefined, retryable: true })
  return true
}

async function localPresentation(ws: ID, request: string, answer: string): Promise<unknown | undefined> {
  const wanted = wantedPresentation(request)
  if (!wanted || !classifyTurn(request).route.match(/read|conversation/)) return undefined
  try {
    const [{ useModuleStore }, { useRecordStore }, { useWorkspaceStore }] = await Promise.all([import('#/stores/moduleStore'), import('#/stores/recordStore'), import('#/stores/workspaceStore')])
    const modules = useModuleStore.getState().modules.filter((m) => m.workspaceId === ws)
    const records = useRecordStore.getState().records.filter((r) => r.workspaceId === ws)
    const name = useWorkspaceStore.getState().workspaces?.find?.((w: { id: string; name: string }) => w.id === ws)?.name
    return buildLocalPresentation({ request, wanted, answerText: answer, workspaceName: name, modules, records }) ?? undefined
  } catch {
    return undefined // a failed local read must never hide the answer
  }
}

function recentLines(ws: ID): string[] {
  return (useStudioStore.getState().sessions[ws]?.chat ?? []).filter((c): c is Extract<ChatItem, { kind: 'user' | 'assistant' }> => c.kind === 'user' || c.kind === 'assistant').slice(-6).map((c) => `${c.kind}: ${c.text.slice(0, 400)}`)
}

/** true when the server path handled the message (a plan card or an error was shown); false to continue with the existing pipeline */
/** a step event updates the line it belongs to: by its own key when it has one (a repeated step is a new line), else by its id */
const sameStep = (a: StepEvent, b: StepEvent) => (a.key || b.key ? a.key === b.key : a.id === b.id)

/** Semantic routing is on in the browser (it needs the AI service); `genius.semanticRouting` = 0 turns it off. Without it the keyword classifier decides, as before. */
const ROUTING_KEY = 'genius.semanticRouting'
export const semanticRoutingEnabled = (): boolean => { try { return typeof localStorage !== 'undefined' && localStorage.getItem(ROUTING_KEY) !== '0' } catch { return false } }
let routingForced: boolean | undefined
/** tests and embedders can force it on or off */
export const forceSemanticRouting = (on: boolean | undefined) => { routingForced = on }
const routingOn = () => routingForced ?? semanticRoutingEnabled()

function appStateOf(ws: ID): AppState {
  const cfg = readConfig(ws)
  const actor = currentActor()
  return {
    hasModules: cfg.modules.some((m) => !m.system && !m.archived),
    moduleCount: cfg.modules.filter((m) => !m.system && !m.archived).length,
    workflowCount: cfg.workflows.length,
    hasVersions: useGeniusStore.getState().versions.some((v) => v.workspaceId === ws && !v.undone),
    canChange: can(actor.role, 'manageFields'),
    discussOnly: useStudioStore.getState().sessions[ws]?.discussOnly ?? false,
  }
}

/** Asks the router what the message means. Shows what it is doing; returns nothing (and the keyword classifier takes over) when it cannot answer. */
async function trySemanticRoute(ws: ID, request: string): Promise<SemanticDecision | undefined> {
  const st = useStudioStore.getState()
  const railId = uid('chat')
  const started = Date.now()
  const key = 'route#1'
  st.push(ws, { id: railId, kind: 'steps', steps: [{ id: 'core', key, agent: 'Router', label: 'Understanding what you mean', status: 'running', startedAt: started }], running: true, startedAt: started })
  const setRail = (steps: StepEvent[], running: boolean, outcome?: TaskOutcome) => useStudioStore.getState().patch(ws, (s) => ({ chat: s.chat.map((c) => (c.id === railId && c.kind === 'steps' ? { ...c, steps, running, outcome, ms: running ? undefined : Date.now() - started } : c)) }))
  const live: StepEvent[] = [{ id: 'core', key, agent: 'Router', label: 'Understanding what you mean', status: 'running', startedAt: started }]
  let decision: SemanticDecision | undefined
  try {
    decision = await routeSemantically({
      request, history: recentLines(ws), state: appStateOf(ws), workspaceId: ws, correlationId: newCorrelationId(Date.now()), transport: httpTransport,
      observers: stateObservers(() => readConfig(ws), currentActor),
      onEvent: (e) => { if (e.phase === 'act' && e.tool) { live.push({ id: 'agent', key: `look#${live.length}`, agent: 'Router', label: `Looking at ${e.tool.replace(/_/g, ' ')}`, status: 'running', startedAt: Date.now() }); setRail([...live], true) } },
    })
  } catch { decision = undefined }
  const looked = live.slice(1).map((x) => ({ ...x, status: 'done' as const }))
  if (!decision) { setRail([{ ...live[0], status: 'skipped', detail: 'used the built-in rules' }], false, 'done'); useStudioStore.getState().patch(ws, (s) => ({ chat: s.chat.filter((c) => c.id !== railId) })); return undefined }
  setRail([{ ...live[0], status: 'done', ms: Date.now() - started, detail: `${decision.tool.replace(/_/g, ' ')}${decision.reason ? ` · ${decision.reason}` : ''}` }, ...looked], false, 'done')
  return decision
}

async function tryServerPlan(ws: ID, request: string): Promise<boolean> {
  const st = useStudioStore.getState()
  // the activity rail shows right away which agents this request will involve (the same deterministic split the server makes), then
  // replaces that with what each agent really did
  const railId = uid('chat')
  const started = Date.now()
  const expected = decompose(request).filter((t) => t.agent !== 'verification')
  const core: StepEvent = { id: 'core', key: 'core#1', agent: 'Genius Core', label: 'Planning with specialist agents', status: 'running', startedAt: started, lines: expected.length ? [`will involve: ${expected.map((t) => agentById(t.agent).label).join(', ')}`] : ['working out what to change'] }
  st.push(ws, { id: railId, kind: 'steps', steps: [core], running: true, startedAt: started })
  const setRail = (steps: StepEvent[], running: boolean, outcome?: TaskOutcome) => useStudioStore.getState().patch(ws, (s) => ({ chat: s.chat.map((c) => (c.id === railId && c.kind === 'steps' ? { ...c, steps, running, outcome, ms: running ? undefined : Date.now() - started } : c)) }))
  try {
    const plan = await proposeOnServer(ws, request, recentLines(ws), st.sessions[ws]?.discussOnly ?? false)
    const agents = plan.agents ?? []
    setRail([
      { ...core, status: 'done', ms: Date.now() - started, lines: undefined, detail: agents.length ? `${agents.length} agents worked on it` : 'planned' },
      ...agents.map((a, i): StepEvent => ({ id: 'agent', key: `agent#${i}`, agent: a.label, label: a.label, status: a.status === 'failed' || a.status === 'denied' || a.status === 'blocked' ? 'error' : a.status === 'skipped' ? 'skipped' : 'done', detail: a.detail })),
    ], false, 'done')
    // conversation is answered by the existing chat path, which keeps the whole conversation
    if (plan.route === 'conversation') { useStudioStore.getState().patch(ws, (s) => ({ chat: s.chat.filter((c) => c.id !== railId) })); return false }
    if (plan.route === 'read') {
      // only real data answers (summary / report / analysis) are drawn from the server; conversation stays on the existing path
      const t = (plan.presentation as { type?: string } | undefined)?.type
      if (t !== 'summary' && t !== 'report' && t !== 'analysis') { useStudioStore.getState().patch(ws, (s) => ({ chat: s.chat.filter((c) => c.id !== railId) })); return false }
      st.push(ws, { id: uid('chat'), kind: 'assistant', text: plan.response, presentation: plan.presentation })
      return true
    }
    st.push(ws, { id: uid('chat'), kind: 'serverRun', request, ops: plan.ops ?? [], planHash: plan.planHash ?? '', lifecycle: plan.lifecycle, response: plan.response, actions: plan.actions })
    return true
  } catch (e) {
    if (serverPathUnavailable(e)) { setRail([{ ...core, status: 'skipped' }], false, 'cancelled'); useStudioStore.getState().patch(ws, (s) => ({ chat: s.chat.filter((c) => c.id !== railId) })); return false }
    setRail([{ ...core, status: 'error', detail: errorMessage(e), lines: undefined }], false, 'failed')
    st.push(ws, { id: uid('chat'), kind: 'assistant', tone: 'error', text: errorMessage(e) })
    return true
  }
}

export async function approveServerRun(ws: ID, itemId: string) {
  const st = useStudioStore.getState()
  const item = st.sessions[ws]?.chat.find((c) => c.id === itemId)
  if (!item || item.kind !== 'serverRun' || item.lifecycle !== 'awaiting_approval' || item.busy) return
  const patch = (p: Partial<Extract<ChatItem, { kind: 'serverRun' }>>) => st.patch(ws, (x) => ({ chat: x.chat.map((c) => (c.id === itemId && c.kind === 'serverRun' ? { ...c, ...p } : c)) }))
  patch({ busy: true })
  try {
    // the exact operations and hash that were shown: the server refuses anything that hashes differently
    const r = await approveOnServer(ws, item.request, item.ops, item.planHash)
    patch({ busy: false, lifecycle: r.lifecycle, response: r.response, actions: r.actions, runId: r.runId })
  } catch (e) {
    patch({ busy: false, response: errorMessage(e) })
  }
}

export function cancelServerRun(ws: ID, itemId: string) {
  useStudioStore.getState().patch(ws, (x) => ({ chat: x.chat.map((c) => (c.id === itemId && c.kind === 'serverRun' && c.lifecycle === 'awaiting_approval' ? { ...c, lifecycle: 'cancelled', response: 'Cancelled. Nothing was changed.' } : c)) }))
}

export async function sendToStudio(ws: ID, text: string, opts: { answers?: QuestionAnswer[]; echo?: boolean; round?: number; stepsId?: string; selections?: GeniSelection[]; destination?: ProjectDestination } = {}) {
  const st = useStudioStore.getState()
  let request = text.trim()
  if (!request || (st.sessions[ws]?.running ?? false)) return
  const stepsId = opts.stepsId ?? uid('chat')
  sound.send()
  // what was pointed at in the preview travels with this message (and with its retries and follow-up rounds); the chips are used up
  const selections = opts.selections ?? takeSelections()
  // a new project asks where to save it every time; the answer is only carried through the follow-up rounds of THIS build and
  // while its unpublished draft is open (refining the draft must not ask again)
  const destination = opts.destination ?? (opts.answers || refinableDesign(ws) ? st.sessions[ws]?.destination : undefined)
  if (opts.echo !== false) st.push(ws, { id: uid('chat'), kind: 'user', text: request, ...(selections.length ? { refs: selections.map(chipLabel) } : {}) })
  // a confirmation, rejection or amendment of a waiting draft is settled before anything else (no model call)
  if (!opts.answers && !selections.length) {
    const gated = await gateStudioTurn(ws, request)
    if (gated === true) return
    if (typeof gated === 'string') request = gated
  }
  // Conversation first: greetings, "baat sun", "I have an idea" get an immediate reply with no CRM scan, no steps and no model call;
  // a message that might or might not be a request gets one short question. Nothing here can draft, apply or call a tool.
  if (!opts.answers && !selections.length) {
    const turn = classifyTurn(request, { discussOnly: st.sessions[ws]?.discussOnly ?? false, history: recentLines(ws) })
    const quick = turn.reply ?? (turn.kind === 'ambiguous' ? turn.clarify : undefined)
    if (quick) { st.push(ws, { id: uid('chat'), kind: 'assistant', text: quick }); return }
  }
  // The router decides what the message MEANS (build, change, ask, explain, chat...) from the abilities that are possible right now.
  // Where it cannot answer, everything below falls back to the keyword rules exactly as before.
  const sem = !opts.answers && !selections.length && routingOn() ? await trySemanticRoute(ws, request) : undefined
  if (sem?.tool === 'chat_reply' && sem.reply) { st.push(ws, { id: uid('chat'), kind: 'assistant', text: sem.reply }); return }
  if (sem?.tool === 'ask_clarification' && sem.question) { st.push(ws, { id: uid('chat'), kind: 'assistant', text: sem.question }); return }
  // Server execution path (opt-in): commands are proposed by the server, reviewed here and approved by plan hash. Questions,
  // read-only and conversational messages never enter it, and any unavailability falls back to the existing builder below.
  if (!opts.answers && !selections.length && serverExecutionEnabled()) {
    const turn = classifyTurn(request, { discussOnly: st.sessions[ws]?.discussOnly ?? false, history: recentLines(ws) })
    // writes get a reviewable plan; data questions get a typed summary/report; conversation never goes through here
    if (sem ? sem.mutating && sem.tool !== 'change_records' : (turn.mutating || turn.kind === 'read' || turn.kind === 'analysis')) {
      if (await tryServerPlan(ws, request)) return
    }
  }
  const discussOnly = st.sessions[ws]?.discussOnly ?? false
  // questions, ideas, "what if" and negated instructions are answered, never drafted (they go straight to the answer path)
  const discussing = discussOnly || (sem ? !sem.mutating : isDiscussion(request))
  // a long description of a CRM to build (it may mention email, "and/or", people to add...) is never one of the small shortcuts below
  const brief = sem ? sem.tool === 'build_crm' : asksForNewCrm(request) || classifyTurn(request, { history: recentLines(ws), hasModules: true }).kind === 'build'
  const speech = analyzeSpeechAct(request)
  const draftingText = speech.act === 'command' && speech.route === 'conversation'
  // data for a module named with /Module_Name: the AI places each value in the right field and asks before creating a field that does not exist
  if (!brief && !discussOnly && !opts.answers && !selections.length && request.includes('/')) {
    const { useModuleStore } = await import('#/stores/moduleStore')
    const hit = findMention(request, useModuleStore.getState().modules.filter((m) => m.workspaceId === ws))
    if (hit && 'unknown' in hit) {
      st.push(ws, { id: uid('chat'), kind: 'assistant', tone: 'error', text: `There is no module called “${hit.unknown}”. Your modules: ${hit.names.join(', ') || 'none yet'}. Type / to pick one.` })
      return
    }
    if (hit && 'ambiguous' in hit) {
      st.push(ws, { id: uid('chat'), kind: 'assistant', text: `“${hit.ambiguous.join('” and “')}” both fit. Type / and pick the exact module.` })
      return
    }
    if (hit && 'module' in hit) {
      let tModule = hit.module
      let tRest = hit.rest
      if (!tRest) {
        st.push(ws, { id: uid('chat'), kind: 'assistant', text: `Got it, ${tModule.name}. Now send the data: one record per line, or any loose text. I will place each value in the right field.` })
        return
      }
      // changing, replacing, deleting records or sending an email: the AI decides what to do, the app resolves, validates and asks once
      if ((!AUTOMATE_RE.test(toCanonical(tRest)) || MAILISH_RE.test(toCanonical(tRest))) && OPERATION_WORDS.test(toCanonical(tRest))) {
        const r = await runOperate(ws, request, tModule, tRest)
        if (r.handled) return
        tModule = r.module
        tRest = r.text
      }
      // sentences in any language (Roman Urdu paragraphs, mixed text) are read by the AI; rows and "label: value" lists are read by rules, instantly
      let b: ReturnType<typeof draftBulk> | null = null
      let readNote = ''
      if (!looksStructured(tRest)) {
        const stepsId2 = uid('chat')
        st.push(ws, { id: stepsId2, kind: 'steps', steps: [{ id: 'handle', label: 'Reading your text and finding the records', status: 'running' }], running: true, startedAt: Date.now() })
        st.patch(ws, { running: true, working: request, retryable: false })
        const ctl2 = new AbortController()
        aborters.set(ws, ctl2)
        let ex: Awaited<ReturnType<typeof extractWithModel>>
        try {
          ex = await extractWithModel({ workspaceId: ws, correlationId: newCorrelationId(Date.now()), modules: useModuleStore.getState().modules.filter((m) => m.workspaceId === ws), target: tModule, request, data: tRest, transport: httpTransport, signal: ctl2.signal })
        } catch {
          ex = { kind: 'unavailable', why: 'error' }
        }
        aborters.delete(ws)
        const done = (outcome: TaskOutcome) => endTask(ws, stepsId2, outcome, outcome === 'done' ? 'draft' : undefined)
        st.patch(ws, { running: false, working: undefined })
        if (ctl2.signal.aborted) { done('cancelled'); return }
        if (ex.kind === 'draft') {
          done('done')
          b = { ...ex.draft, notes: ex.draft.notes }
          readNote = ' I read it with the AI and mapped every value to a field.'
        } else if (ex.kind === 'none') {
          done('failed')
          st.push(ws, { id: uid('chat'), kind: 'assistant', text: ex.message })
          return
        } else {
          // the AI could not be reached: rules still do what they can, and the person is told
          done('failed')
          st.push(ws, { id: uid('chat'), kind: 'assistant', tone: 'muted', text: 'The AI could not read this text just now, so I used the simple rules instead. Check the review carefully.' })
        }
      }
      b ??= draftBulk(ws, tModule, request, tRest)
      if ('empty' in b) {
        st.push(ws, { id: uid('chat'), kind: 'assistant', text: 'I could not find any data in that message. Send the data after the module name.' })
        return
      }
      st.patch(ws, { bulkDraft: b, recordDraft: null, config: null, asking: null, request, retryable: false })
      const ask = b.newFields.length ? ` ${b.newFields.length} value${b.newFields.length === 1 ? ' has' : 's have'} no field in ${b.moduleName} yet (${b.newFields.map((f) => f.label).join(', ')}). I will not create a field without your yes.` : ''
      st.push(ws, { id: uid('chat'), kind: 'assistant', text: `I found ${b.rows.length} record${b.rows.length === 1 ? '' : 's'} for ${b.moduleName}.${readNote}${ask}${b.problems.length ? `\n\nProblems: ${b.problems.slice(0, 3).join('; ')}.` : ''}` })
      return
    }
  }
  // "send email to someone@example.com that ...": no module needed, only an address and what to say
  if (!brief && !discussing && !draftingText && !opts.answers && !selections.length && !request.includes('/') && (!sem || sem.tool === 'change_records') && EMAIL_INTENT.test(request)) {
    const { useModuleStore } = await import('#/stores/moduleStore')
    const mods = useModuleStore.getState().modules.filter((m) => m.workspaceId === ws && !m.archived && !m.system)
    const target = mods.find((m) => request.toLowerCase().includes(m.name.toLowerCase())) ?? mods[0]
    const r = await runOperate(ws, request, target, request)
    if (r.handled) return
  }
  // a record from plain words ("add employee Abdullah in data"): drafted from the project's own modules, never guessed, and written only on Confirm
  if (!brief && !discussing && !opts.answers && !selections.length && (!sem || sem.tool === 'change_records')) {
    const rec = draftRecord(ws, request)
    if (rec?.kind === 'ambiguous') {
      st.push(ws, { id: uid('chat'), kind: 'assistant', text: rec.message })
      return
    }
    if (rec?.kind === 'draft') {
      const d = rec.draft
      st.patch(ws, { recordDraft: d, config: null, asking: null, request, retryable: false })
      st.push(ws, { id: uid('chat'), kind: 'assistant', text: d.problems.length ? `${d.summary}\n\nIt cannot be added yet: ${d.problems.join('; ')}. Send the missing details, for example “add ${d.moduleName.replace(/s$/i, '').toLowerCase()} ${d.lines[0]?.value ?? ''} with email name@example.com”.` : `${d.summary}${d.permission.allowed ? '' : `\n\n${d.permission.message}`}` })
      if (!d.problems.length && d.permission.allowed) st.push(ws, { id: uid('chat'), kind: 'assistant', tone: 'muted', text: 'Nothing is saved until you press Confirm.' })
      return
    }
  }
  // DATA pointed at in the preview (a record or one of its values): it is changed as records, through the operate path, never by redesigning the module
  if (selections.length && selections.every((x) => x.kind === 'data') && !opts.answers && !discussOnly) {
    const { useModuleStore } = await import('#/stores/moduleStore')
    const first = selections[0]
    const target = useModuleStore.getState().modules.find((m) => m.id === first.moduleId && m.workspaceId === ws)
    if (target) {
      const context = selections.map((x) => `Selected data: record id ${x.recordId ?? '?'} of module "${target.name}"${x.fieldId ? `, field "${target.fields.find((f) => f.id === x.fieldId)?.label ?? x.fieldId}"` : ''}${x.text ? `, value shown: "${x.text.slice(0, 200)}"` : ''}. Apply the request to this record only.`).join('\n')
      const r = await runOperate(ws, request, target, `${request}\n\n${context}`)
      if (r.handled) return
    }
  }
  // the follow-up rounds of one task (the app settling obvious details itself) continue the same activity, so its timer keeps the real start
  const continuing = !!opts.stepsId && st.sessions[ws]?.chat.some((c) => c.id === stepsId)
  if (continuing) st.patch(ws, (s) => ({ chat: s.chat.map((c) => (c.id === stepsId && c.kind === 'steps' ? { ...c, running: true, outcome: undefined, ms: undefined } : c)) }))
  else st.push(ws, { id: stepsId, kind: 'steps', steps: [], running: true, startedAt: Date.now() })
  st.patch(ws, { running: true, asking: null, request, selections, working: request, retryable: false, config: null, recordDraft: null, bulkDraft: null, operatePlan: null })
  const ctl = new AbortController()
  aborters.set(ws, ctl)
  const update = (fn: (i: Extract<ChatItem, { kind: 'steps' }>) => Extract<ChatItem, { kind: 'steps' }>) =>
    useStudioStore.getState().patch(ws, (s) => ({ chat: s.chat.map((c) => (c.id === stepsId && c.kind === 'steps' ? fn(c) : c)) }))
  let out: RunOutput | null = null
  let failed: string | null = null
  try {
    out = await runGenius({ workspaceId: ws, request, answers: opts.answers, destination, selections, discussOnly, baseBlueprint: selections.length ? refinableDesign(ws) : undefined, signal: ctl.signal, ...(sem && intentOf(sem) ? { intentHint: intentOf(sem) } : {}), onStep: (e) => { if (e.status === 'running') sound.step(); update((i) => ({ ...i, steps: i.steps.some((s) => sameStep(s, e)) ? i.steps.map((s) => (sameStep(s, e) ? e : s)) : [...i.steps, e] })) } }, { transport: httpTransport })
  } catch (e) {
    if (!ctl.signal.aborted) failed = e instanceof Error ? e.message : 'unknown problem'
  }
  aborters.delete(ws)
  if (ctl.signal.aborted) {
    // cancelStudio already closed the activity at the moment of the click; keep that time
    useStudioStore.getState().patch(ws, { running: false, working: undefined })
    return
  }
  if (failed !== null) {
    if (await dataFallback(ws, request, stepsId, update)) return
    update((i) => ({ ...i, running: false, ms: Date.now() - i.startedAt, outcome: 'failed' }))
    useStudioStore.getState().push(ws, { id: uid('chat'), kind: 'assistant', tone: 'error', text: failureText(request, `something went wrong on our side (${failed})`, 'Nothing was changed.') })
    useStudioStore.getState().patch(ws, { retryable: true, running: false, working: undefined })
    return
  }
  update((i) => ({ ...i, running: false, ms: Date.now() - i.startedAt, outcome: 'done' }))
  useStudioStore.getState().patch(ws, { running: false, working: undefined })
  if (out) await handleOutput(ws, request, out, { ...opts, stepsId, selections, destination })
}

/** close the activity of a task with how it ended (the timer stops here) */
function endTask(ws: ID, stepsId: string | undefined, outcome: TaskOutcome, result?: TaskResult) {
  if (!stepsId) return
  useStudioStore.getState().patch(ws, (s) => ({ chat: s.chat.map((c) => (c.id === stepsId && c.kind === 'steps' ? { ...c, running: false, outcome, result: result ?? c.result, ms: c.ms ?? Date.now() - c.startedAt } : c)) }))
}

async function handleOutput(ws: ID, request: string, out: RunOutput, opts: { answers?: QuestionAnswer[]; round?: number; stepsId?: string; selections?: GeniSelection[]; destination?: ProjectDestination }) {
  const st = useStudioStore.getState()
  const say = (text: string, tone?: 'error' | 'muted') => st.push(ws, { id: uid('chat'), kind: 'assistant', text, tone })
  const sid = opts.stepsId
  const end = (outcome: TaskOutcome, result?: TaskResult) => endTask(ws, sid, outcome, result)
  if (out.kind === 'configure') {
    st.patch(ws, { config: out.draft, configuring: false, previewHint: Date.now() })
    end('done', 'draft')
    sound.done()
    const d = out.draft
    say(`${d.summary}${d.permission.allowed ? '' : `\n\n${d.permission.message ?? 'Your role is not allowed to make this change.'} You can look at the preview, but only someone with access can confirm it.`}`)
    if (d.permission.allowed) say('The preview on the right shows what it will do on your real records. Nothing is saved until you press Confirm.', 'muted')
    return
  }
  if (out.kind === 'configure_invalid') {
    sound.error()
    st.patch(ws, { configuring: false })
    end('failed')
    const lines = out.errors.slice(0, 5).map((e) => `• ${e.path === '(root)' ? '' : `${e.path}: `}${e.message}`)
    say(`${failureText(request, `the request did not match your existing fields${out.attempts ? ', even after one automatic fix' : ''}`, 'Nothing was saved or changed.')}\n\n${lines.join('\n')}\n\nCheck the field names, or say it another way.`, 'error')
    return
  }
  if (out.kind === 'clarify' && out.intent === 'configure') {
    sound.ask()
    // a configuration is only ever drafted from names the person confirmed: only a question with a single possible answer is settled silently
    const { auto, ask } = autoAnswerConfigure(out.questions)
    if (auto.length) st.push(ws, { id: uid('chat'), kind: 'qa', title: 'Filled in the obvious detail', pairs: auto.map((a) => ({ q: a.question, a: a.answer, auto: true })) })
    if (!ask.length) {
      if ((opts.round ?? 0) >= MAX_AUTO_ROUNDS) {
        end('failed')
        say(failureText(request, 'I could not settle the details on my own', 'Nothing was changed.') + '\n\nSay which fields you mean and send it again.', 'error')
        return
      }
      await sendToStudio(ws, request, { answers: [...(opts.answers ?? []), ...auto], echo: false, round: (opts.round ?? 0) + 1, stepsId: sid, selections: opts.selections })
      return
    }
    st.patch(ws, { asking: ask, autoPending: [...(opts.answers ?? []), ...auto], configuring: true })
    end('waiting')
    say('A few details need fixing. I will not guess between names, so I need one thing from you.')
    return
  }
  if (out.kind === 'destination') {
    // never answered silently: this is the one question the person always sees, before anything is designed
    sound.ask()
    st.patch(ws, { asking: [out.question], autoPending: opts.answers ?? [], configuring: false, destination: undefined })
    end('waiting')
    say('Before I design anything, tell me where this project should live.')
    return
  }
  if (out.kind === 'clarify') {
    sound.ask()
    const { auto, ask } = autoAnswer(out.questions, request)
    const pairs = auto.map((a) => ({ q: a.question, a: a.answer, auto: true }))
    if (pairs.length) st.push(ws, { id: uid('chat'), kind: 'qa', title: ask.length ? 'Filled in the obvious details' : "Confirmed the CRM's scope and defaults", pairs })
    if (ask.length === 0) {
      if ((opts.round ?? 0) >= MAX_AUTO_ROUNDS) {
        end('failed')
        say(failureText(request, 'I could not settle the details on my own', 'Nothing was changed.') + '\n\nAdd a little more about your business and send it again.', 'error')
        st.patch(ws, { retryable: false })
        return
      }
      await sendToStudio(ws, request, { answers: [...(opts.answers ?? []), ...auto], echo: false, round: (opts.round ?? 0) + 1, stepsId: sid, selections: opts.selections })
      return
    }
    st.patch(ws, { asking: ask, autoPending: [...(opts.answers ?? []), ...auto] })
    end('waiting')
    say("I'll build a practical CRM from this. A couple of details are worth confirming first.")
    return
  }
  if (out.kind === 'proposal') {
    st.patch(ws, { proposalId: out.proposal.id, ...(out.valid ? { previewHint: Date.now() } : {}) })
    const ok = out.valid
    if (ok) sound.done(); else sound.error()
    end(ok ? 'done' : 'failed', ok ? 'draft' : undefined)
    say(ok ? out.proposal.summary || 'Your CRM design is ready.' : failureText(request, friendlyStatus(out.stoppedBecause ?? 'the design still has problems'), 'Nothing was applied. The details are under Review changes.'), ok ? undefined : 'error')
    if (ok && out.enriched?.some((e) => e.added)) {
      const done = out.enriched.filter((e) => e.added).map((e) => `${e.added} ${e.layer}${e.added === 1 ? '' : 's'}`).join(', ')
      say(`Specialist agents added ${done} on top of the data model.${out.enriched.some((e) => e.layer === 'data flow' && e.added) ? ' Data flows are created switched off; you turn them on in Data Flow.' : ''}`, 'muted')
    }
    if (ok && out.omitted?.length) {
      const left = out.omitted.slice(0, 6).map((o) => `• ${o.kind} ${o.id}${o.where ? ` (${o.where})` : ''}: ${friendlyStatus(o.reason)}`).join('\n')
      say(`I built everything that passed every check. ${describeOmitted(out.omitted)} could not be built correctly, so ${out.omitted.length === 1 ? 'it was' : 'they were'} left out instead of being guessed:\n\n${left}${out.omitted.length > 6 ? `\n• and ${out.omitted.length - 6} more` : ''}\n\nAsk for any of them by name and I will add it on top of this design.`, 'muted')
    }
    if (ok) say(out.proposal.kind === 'build' ? `The preview shows the result with sample data. Press Publish to ${out.proposal.destination?.mode === 'current' ? 'save it in this workspace' : out.proposal.destination?.workspaceName ? `create the new workspace “${out.proposal.destination.workspaceName}” with it` : 'create it in a new workspace'}.` : 'Press Publish to apply this change to the project. You can undo it from History.', 'muted')
    return
  }
  if (out.kind === 'answer' && !st.sessions[ws]?.discussOnly && (asksForNewCrm(request) || classifyTurn(request, { hasModules: true }).kind === 'build')) {
    // an explicit request to BUILD must end in a design, a question or an error: text that merely describes one is never shown as the result
    sound.error()
    end('failed')
    say(failureText(request, 'the AI described a design instead of producing one that can be previewed', 'Nothing was designed, created or changed.') + '\n\nSend the request again to retry the build.', 'error')
    st.patch(ws, { retryable: true })
    return
  }
  if (out.kind === 'answer') {
    end('done', 'answer')
    const answerText = withNoChangeNote(out.text, false) + (out.references.length ? `\n\nBased on: ${out.references.join(', ')}` : '')
    // a summary / report request gets a dedicated presentation, with every figure counted from the workspace's real records
    const presentation = await localPresentation(ws, request, out.text)
    st.push(ws, { id: uid('chat'), kind: 'assistant', text: answerText, ...(presentation ? { presentation } : {}) })
    return
  }
  if (out.kind === 'restore') {
    end('done', 'plain')
    say(out.text)
    return
  }
  if (await dataFallback(ws, request, sid ?? '', null)) return
  sound.error()
  end('failed')
  say(failureText(request, friendlyStatus(out.message), 'Nothing was changed.'), 'error')
  st.patch(ws, { retryable: out.retryable })
}

export function answerAsked(ws: ID, answers: QuestionAnswer[]) {
  const s = useStudioStore.getState()
  const sess = s.sessions[ws]
  if (!sess) return
  // the task that was waiting for this answer is finished waiting
  s.patch(ws, (x) => ({ chat: x.chat.map((c) => (c.kind === 'steps' && c.outcome === 'waiting' ? { ...c, outcome: 'done' as const } : c)) }))
  s.push(ws, { id: uid('chat'), kind: 'qa', title: sess.configuring ? 'Your answer' : answers.some((a) => a.questionId === 'destination') ? 'Where to save it' : "Confirmed the CRM's core details", pairs: answers.map((a) => ({ q: a.question, a: a.answer, auto: false })) })
  // where to save it is not a design answer: it is kept for this build only and never stored in the project's memory
  const destination = destinationFromAnswers(answers) ?? sess.destination
  if (destination) s.patch(ws, { destination })
  void sendToStudio(ws, sess.request, { answers: withoutDestination([...sess.autoPending, ...answers]), destination, echo: false, round: 1, selections: sess.selections ?? [] })
}

/** "Skip" takes each question's own default (or its first option) so the build can go on. For a configuration it stops instead: a name is never guessed. */
export function skipAsked(ws: ID) {
  const sess = useStudioStore.getState().sessions[ws]
  if (!sess?.asking) return
  if (sess.configuring) {
    const s = useStudioStore.getState()
    s.patch(ws, { asking: null, configuring: false })
    s.push(ws, { id: uid('chat'), kind: 'assistant', text: 'Okay. I did not build anything. Say which fields you mean whenever you are ready.', tone: 'muted' })
    return
  }
  const at = new Date().toISOString()
  answerAsked(ws, sess.asking.map((q) => ({ questionId: q.id, question: q.question, answer: q.safeDefault ?? q.options[0] ?? 'Use your best judgement', at })))
}

// ---- the configuration draft: Confirm / Edit / Cancel -----------------------------------------------------------------------

const say = (ws: ID, text: string, tone?: 'error' | 'muted', link?: ChatLink) => useStudioStore.getState().push(ws, { id: uid('chat'), kind: 'assistant', text, tone, link })
const setDraft = (ws: ID, d: ConfigDraft | null) => useStudioStore.getState().patch(ws, { config: d })

/**
 * Confirm: save the draft through the engine (validated again, permission checked, versioned, persisted), run it (recalculate
 * the affected records, refresh the widgets) and say where it lives. A role without the permission gets the reason, not a save.
 */
export async function confirmConfig(ws: ID): Promise<boolean> {
  const draft = useStudioStore.getState().sessions[ws]?.config
  if (!draft || draft.status !== 'draft') return false
  if (!draft.permission.allowed) {
    say(ws, `${draft.permission.message ?? 'Your role is not allowed to make this change.'} Nothing was saved. Ask someone with access to confirm it, or use a different role.`, 'error')
    return false
  }
  // the apply gets its own activity: apply -> verify -> done, with the real timer
  const stepsId = uid('chat')
  const startedAt = Date.now()
  const store = useStudioStore.getState()
  store.push(ws, { id: stepsId, kind: 'steps', steps: [{ id: 'apply', label: 'apply', status: 'running' }], running: true, startedAt })
  store.patch(ws, { running: true, working: `apply ${draft.kind}` })
  const setSteps = (steps: StepEvent[]) => useStudioStore.getState().patch(ws, (s) => ({ chat: s.chat.map((c) => (c.id === stepsId && c.kind === 'steps' ? { ...c, steps } : c)) }))
  const finish = (outcome: TaskOutcome, result?: TaskResult) => {
    useStudioStore.getState().patch(ws, (s) => ({ running: false, working: undefined, chat: s.chat.map((c) => (c.id === stepsId && c.kind === 'steps' ? { ...c, running: false, outcome, result, ms: Date.now() - c.startedAt } : c)) }))
  }
  let r: Awaited<ReturnType<typeof confirmDraft>>
  try {
    r = await confirmDraft(draft, { approvedPlanHash: draft.planHash })
  } catch (e) {
    setSteps([{ id: 'apply', label: 'apply', status: 'error' }])
    finish('failed')
    sound.error()
    say(ws, failureText(`Save the ${kindLabelOf(draft.kind)}`, `something went wrong on our side (${e instanceof Error ? e.message : 'unknown'})`, 'Nothing was saved.'), 'error')
    return false
  }
  if (!r.ok) {
    setSteps([{ id: 'apply', label: 'apply', status: 'error' }])
    finish('failed')
    sound.error()
    say(ws, failureText(`Save the ${kindLabelOf(draft.kind)}`, friendlyStatus(r.message), 'Nothing was saved.'), 'error')
    return false
  }
  setSteps([{ id: 'apply', label: 'apply', status: 'done' }, { id: 'verify', label: 'verify', status: 'running' }])
  // success is only reported once the saved item can be read back from the stored configuration
  const verified = !!r.savedId && !!useEngineStore.getState().get(ws, draft.kind as ConfigKind, r.savedId)
  if (!verified) {
    setSteps([{ id: 'apply', label: 'apply', status: 'done' }, { id: 'verify', label: 'verify', status: 'error' }])
    finish('failed')
    sound.error()
    say(ws, failureText(`Save the ${kindLabelOf(draft.kind)}`, 'it could not be found after saving', 'The change may have been applied. Check History to be sure.'), 'error', { label: 'Open History', to: '/history' })
    return false
  }
  setSteps([{ id: 'apply', label: 'apply', status: 'done' }, { id: 'verify', label: 'verify', status: 'done' }])
  finish('done', 'applied')
  sound.done()
  setDraft(ws, { ...draft, status: 'saved', savedId: r.savedId })
  learnFromAction(ws, { request: draft.request, modules: moduleNamed(draft.entity) })
  useStudioStore.getState().push(ws, { id: uid('chat'), kind: 'assistant', text: `${r.message}${r.warnings.length ? `\n\n${r.warnings.join(' ')}` : ''}\n\nYou can undo this from History.`, presentation: executionFromConfig(draft.kind, r.savedId!, `${r.message}${r.warnings.length ? ` ${r.warnings.join(' ')}` : ''} You can undo this from History.`), ...(r.link ? { link: { label: r.link.label, to: r.link.to, tab: r.link.tab, moduleId: r.link.moduleId, dashboardId: r.link.dashboardId } } : {}) })
  return true
}

const kindLabelOf = (k: string) => (k === 'calculations' ? 'calculation' : k === 'conditional_rules' ? 'rule' : 'dashboard')

export function cancelConfig(ws: ID) {
  const draft = useStudioStore.getState().sessions[ws]?.config
  if (!draft || draft.status !== 'draft') return
  setDraft(ws, null)
  say(ws, 'Cancelled. Nothing was saved or changed.', 'muted')
}

/**
 * Edit: hand the draft to the editor that already exists for it. A calculation or rule opens in the module's Calculations /
 * Rules editor with the draft loaded (nothing is saved until Save there). A dashboard has no unsaved editor, so it is saved
 * as the person's own dashboard (validated, permission checked) and opened in the dashboard builder to adjust.
 * Returns the page to go to, or null when it could not be opened.
 */
export function editConfig(ws: ID): string | null {
  const draft = useStudioStore.getState().sessions[ws]?.config
  if (!draft || draft.status !== 'draft') return null
  if (!draft.permission.allowed) {
    say(ws, `${draft.permission.message ?? 'Your role is not allowed to make this change.'} The editor would not let you save it either.`, 'error')
    return null
  }
  if (draft.kind === 'dashboards') {
    const userId = useSettingsStore.getState().settings.currentUserId ?? ''
    const res = saveConfig(ws, { ...(draft.body as DashboardBody), scope: 'user', userId }, { expected: 'dashboards', ownerId: userId })
    if (!res.ok || !res.item) {
      say(ws, `Could not open it in the dashboard builder. ${res.errors[0]?.message ?? ''}`.trim(), 'error')
      return null
    }
    useSelectionStore.getState().set({ dashboardId: res.item.id })
    useConfigNav.getState().set({ dashboard: { workspaceId: ws, dashboardId: res.item.id } })
    setDraft(ws, { ...draft, status: 'saved', savedId: res.item.id })
    say(ws, `Opened as your own dashboard “${(draft.body as DashboardBody).name}” in the builder. Adjust the widgets there; it is already saved, and you can delete it from the dashboard menu.`, 'muted')
    return '/dashboards'
  }
  const moduleId = draft.entity ?? (draft.body as { entity?: string }).entity
  if (!moduleId) return null
  useConfigNav.getState().set({ module: { workspaceId: ws, moduleId, tab: draft.kind === 'calculations' ? 'calculations' : 'rules', body: draft.body as unknown as Record<string, unknown> } })
  setDraft(ws, null)
  say(ws, `Opened in the ${draft.kind === 'calculations' ? 'Calculations' : 'Rules'} editor with your draft loaded. Nothing is saved until you press Save there.`, 'muted')
  return `/m/${moduleId}`
}

/**
 * Stop the task that is running. The timer stops right here. Changes that were already applied before the click stay
 * (they are not reversed); the chat says so and points to History for undo.
 */
export function cancelStudio(ws: ID) {
  const sess = useStudioStore.getState().sessions[ws]
  if (!sess?.running) return
  aborters.get(ws)?.abort()
  useStudioStore.getState().patch(ws, (s) => ({ running: false, working: undefined, chat: s.chat.map((c) => (c.kind === 'steps' && c.running ? { ...c, running: false, outcome: 'cancelled' as const, ms: Date.now() - c.startedAt } : c)) }))
  say(ws, 'Task cancelled. None of its changes had been applied. Changes applied earlier are not reversed; you can undo them from History.', 'muted', { label: 'Open History', to: '/history' })
}

/** Confirm a drafted record: the approval carries the hash stamped on that exact draft, and the saved record is read back and checked. */
export function confirmRecord(ws: ID): boolean {
  const d = useStudioStore.getState().sessions[ws]?.recordDraft
  if (!d || d.status !== 'draft') return false
  const r = confirmRecordDraft(d, { approvedPlanHash: d.planHash })
  if (!r.ok) {
    say(ws, r.message, 'error')
    return false
  }
  const v = r.verification
  useStudioStore.getState().patch(ws, { recordDraft: { ...d, status: 'saved', savedId: r.record.id } })
  learnFromAction(ws, { request: d.request, modules: [{ name: d.moduleName }] })
  say(ws, v.status === 'SUCCESS' ? `Added to ${d.moduleName}. I read the record back and all ${v.checked} value${v.checked === 1 ? '' : 's'} match.` : `Added to ${d.moduleName}, but ${v.status === 'FAILURE' ? 'the saved record does not match what you approved' : `these values did not match: ${v.mismatched.join(', ')}`}. Open the record and check it.`, v.status === 'SUCCESS' ? undefined : 'error')
  return true
}

export function cancelRecord(ws: ID) {
  const d = useStudioStore.getState().sessions[ws]?.recordDraft
  if (!d || d.status !== 'draft') return
  useStudioStore.getState().patch(ws, { recordDraft: null })
  say(ws, 'Cancelled. Nothing was saved.', 'muted')
}

/** The person's yes or no on creating one new field. The plan (and its hash) changes with it. */
export function decideBulkField(ws: ID, key: string, decision: 'create' | 'skip') {
  const d = useStudioStore.getState().sessions[ws]?.bulkDraft
  if (!d || d.status !== 'draft') return
  useStudioStore.getState().patch(ws, { bulkDraft: decideField(d, key, decision) })
}

export function confirmBulk(ws: ID): boolean {
  const d = useStudioStore.getState().sessions[ws]?.bulkDraft
  if (!d || d.status !== 'draft') return false
  if (undecided(d).length) {
    say(ws, `Decide on ${undecided(d).map((f) => f.label).join(', ')} first: create the field or skip it.`, 'error')
    return false
  }
  const r = confirmBulkDraft(d, { approvedPlanHash: d.planHash })
  if (!r.ok) {
    say(ws, r.message, 'error')
    return false
  }
  const v = r.verification
  useStudioStore.getState().patch(ws, { bulkDraft: { ...d, status: 'saved' } })
  if (v.saved > 0) learnFromAction(ws, { request: d.request, modules: [{ name: d.moduleName }] })
  const made = v.fieldsCreated.length ? ` Created the field${v.fieldsCreated.length === 1 ? '' : 's'} ${v.fieldsCreated.join(', ')}.` : ''
  say(ws, v.status === 'SUCCESS' ? `Added ${v.saved} record${v.saved === 1 ? '' : 's'} to ${d.moduleName}.${made} I read them back and every value matches.` : `${v.saved} of ${v.rows} records were added to ${d.moduleName}.${made} ${v.mismatched ? `${v.mismatched} did not read back exactly as approved. ` : ''}Open the module and check them.`, v.status === 'SUCCESS' ? undefined : 'error')
  // "…and summarize how many employees are in each department": counted from the saved records, not guessed
  const ask = /how many[^.?]*?\beach\s+([a-z][a-z ]{1,30}?)(?:[.?!]|$)/i.exec(d.request)
  if (ask && v.saved > 0) {
    void import('#/stores/moduleStore').then(({ useModuleStore }) => {
      const m = useModuleStore.getState().modules.find((x) => x.id === d.moduleId)
      const key = ask[1].trim().toLowerCase().replace(/[^a-z0-9]+/g, '')
      const f = m?.fields.find((x) => x.label.toLowerCase().replace(/[^a-z0-9]+/g, '') === key)
      if (!m || !f) return
      void import('#/stores/recordStore').then(({ useRecordStore }) => {
        const counts = new Map<string, number>()
        for (const r of useRecordStore.getState().records.filter((x) => x.moduleId === d.moduleId)) {
          const raw = r.data[f.id]
          const label = f.options?.find((o) => o.id === raw)?.label ?? String(raw ?? '').trim() ?? ''
          counts.set(label || '(none)', (counts.get(label || '(none)') ?? 0) + 1)
        }
        say(ws, `${m.name} by ${f.label}: ${[...counts.entries()].map(([k, n]) => `${k} ${n}`).join(', ')}.`)
      })
    })
  }
  return true
}

export function cancelBulk(ws: ID) {
  const d = useStudioStore.getState().sessions[ws]?.bulkDraft
  if (!d || d.status !== 'draft') return
  useStudioStore.getState().patch(ws, { bulkDraft: null })
  say(ws, 'Cancelled. Nothing was saved and no field was created.', 'muted')
}

/**
 * What to tell the person when the AI could not finish: the real reason in plain words, what is safe (nothing changed) and the
 * most useful next step for THIS request, instead of a bare refusal.
 */
function unavailableReply(why: string, message: string | undefined, request: string): string {
  const long = request.length > 700
  const tips: string[] = []
  if (why === 'auth_required') return 'Your session has expired. Sign in again and send this once more. Nothing was changed.'
  if (why === 'insufficient_credits' || why === 'limit_reached') return message ?? 'You have used all the AI credits on your plan. Nothing was changed. Upgrade or wait for the next reset, then send this again.'
  if (why === 'too_large') tips.push('Send it in two or three smaller parts, for example one module or one task at a time.')
  else if (long) tips.push('This is a long request. Splitting it into smaller steps makes it much more likely to finish.')
  if (why === 'bad_request') tips.push('Try rewording it a little, for example “schedule a meeting with name@email.com tomorrow at 3 pm”.')
  if (!tips.length) tips.push('The AI is busy right now. I already tried other models, so give it about a minute and send the same message again.')
  return `${message ? message.replace(/\s*Your CRM is unchanged\.?$/i, '').trim() : 'I could not finish this one just now.'} Nothing was changed.\n\n${tips.join(' ')}`
}

const AUTOMATE_RE = /\b(workflow|automation|automate|whenever|every time|every (day|week|month)|trigger|when .{0,40}\b(is|are) (created|added|updated|changed))\b/i
/** email automations (welcome email, auto-reply) are handled with the record operations; every other workflow goes to the build pipeline */
const MAILISH_RE = /\b(e-?mail|auto-?reply|welcome mail|newsletter)\b/i
/** instructions that need no module: an email to an address, an email automation, or a video meeting */
const EMAIL_INTENT = /\b(send|write|mail)\b[^.]{0,40}\be-?mail\b|\be-?mail\b[^.]{0,60}[^\s@]+@[^\s@]+\.[^\s@]+|\bauto-?reply\b|\b(welcome|follow-?up|thank[- ]you)\s+e-?mail\b|\be-?mail\s+(automation|template)\b|\bautomation\b[^.]{0,80}\be-?mail\b|\b(schedule|create|book|arrange|set up|make|setup)\b[^.]{0,40}\b(meeting|google meet|zoom|meet link)\b|\b(meeting|google meet|zoom)\b[^.]{0,40}\b(link|invite)\b/i

/**
 * One instruction about records or an email. Returns { handled: true } when it was dealt with here (a plan, a question, a refusal)
 * and { handled: false, module, text } when every operation was "add", so the data flow (which asks before creating a field) takes it.
 */
async function runOperate(ws: ID, request: string, target: Module | undefined, instruction: string): Promise<{ handled: true } | { handled: false; module: Module; text: string }> {
  const st = useStudioStore.getState()
  const say = (text: string, tone?: 'error' | 'muted') => st.push(ws, { id: uid('chat'), kind: 'assistant', text, tone })
  const stepsId = uid('chat')
  st.push(ws, { id: stepsId, kind: 'steps', steps: [{ id: 'handle', label: 'Working out what to do', status: 'running' }], running: true, startedAt: Date.now() })
  st.patch(ws, { running: true, working: request, retryable: false })
  const ctl = new AbortController()
  aborters.set(ws, ctl)
  const { useModuleStore } = await import('#/stores/moduleStore')
  let out: Awaited<ReturnType<typeof operateWithModel>>
  try {
    out = await operateWithModel({ workspaceId: ws, correlationId: newCorrelationId(Date.now()), modules: useModuleStore.getState().modules.filter((m) => m.workspaceId === ws), target, request, instruction, transport: httpTransport, signal: ctl.signal })
  } catch {
    out = { kind: 'unavailable', why: 'error' }
  }
  aborters.delete(ws)
  st.patch(ws, { running: false, working: undefined })
  if (ctl.signal.aborted) { endTask(ws, stepsId, 'cancelled'); return { handled: true } }
  if (out.kind === 'plan') {
    endTask(ws, stepsId, 'done', 'draft')
    st.patch(ws, { operatePlan: out.plan, bulkDraft: null, recordDraft: null, config: null, asking: null, request })
    say(`${out.plan.summary}${out.plan.problems.length ? `\n\n${out.plan.steps.length ? 'I can do the rest, but not this' : 'I could not do this'}: ${out.plan.problems.slice(0, 3).join(' ')}` : ''}${out.plan.permission.allowed ? '' : `\n\n${out.plan.permission.message}`}`)
    if (out.plan.steps.length && out.plan.permission.allowed) say('Nothing is changed or sent until you press Confirm.', 'muted')
    return { handled: true }
  }
  if (out.kind === 'add_only') {
    endTask(ws, stepsId, 'done', 'draft')
    return { handled: false, module: out.module, text: out.text }
  }
  endTask(ws, stepsId, out.kind === 'ask' ? 'waiting' : 'failed')
  if (out.kind === 'ask') say(out.question)
  else if (out.kind === 'none') say(out.message)
  else say(unavailableReply(out.why, 'message' in out ? out.message : undefined, request), 'error')
  return { handled: true }
}

export async function confirmOperate(ws: ID): Promise<boolean> {
  const p = useStudioStore.getState().sessions[ws]?.operatePlan
  if (!p || p.status !== 'draft') return false
  const { api } = await import('#/lib/api')
  const { integrationsApi } = await import('#/services/integrations/client')
  const { invalidateAutomationRules } = await import('#/services/integrations/automationRunner')
  const { useAuthStore } = await import('#/genius/auth/authStore')
  useStudioStore.getState().patch(ws, { running: true, working: 'Applying the plan' })
  const r = await runPlan(p, { approvedPlanHash: p.planHash }, {
    sendEmail: (m) => api<{ id?: string }>('/api/crm-send', { body: m }),
    automation: {
      saveTemplate: (t) => integrationsApi.saveTemplate(t),
      saveRule: (x) => integrationsApi.saveRule(x),
      data: () => integrationsApi.automation(),
      invalidate: invalidateAutomationRules,
    },
    meetings: {
      status: async () => { const d = await api<{ status: { google: { connected: boolean }; zoom: { connected: boolean } } }>('/api/meetings'); return { google: !!d.status.google.connected, zoom: !!d.status.zoom.connected } },
      create: async (m) => (await api<{ meeting: { joinUrl?: string; provider?: string } }>('/api/meetings', { body: { action: 'create', meeting: m } })).meeting,
    },
    authEmail: () => useAuthStore.getState().email,
  })
  useStudioStore.getState().patch(ws, { running: false, working: undefined })
  if (!r.ok) {
    say(ws, r.message, 'error')
    return false
  }
  useStudioStore.getState().patch(ws, { operatePlan: { ...p, status: 'done', results: r.results } })
  if (r.status !== 'FAILURE') learnFromPlan(ws, p, r.results)
  const lines = r.results.map((x) => `${x.ok && x.verified ? '✓' : '✗'} ${x.detail}`).join('\n')
  say(ws, `${r.status === 'SUCCESS' ? 'Done. I read everything back and it matches.' : r.status === 'PARTIAL_SUCCESS' ? 'Partly done. Some steps did not complete or did not read back correctly:' : 'Nothing worked:'}\n\n${lines}`, r.status === 'SUCCESS' ? undefined : 'error')
  return true
}

export function cancelOperate(ws: ID) {
  const p = useStudioStore.getState().sessions[ws]?.operatePlan
  if (!p || p.status !== 'draft') return
  useStudioStore.getState().patch(ws, { operatePlan: null })
  say(ws, 'Cancelled. Nothing was changed or sent.', 'muted')
}
