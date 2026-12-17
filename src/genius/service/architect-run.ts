import type { ID } from '#/types'
import {
  analyzeRequest,
  appendEntry,
  briefFor,
  checkDesign,
  confirmationsFor,
  errorsOf,
  fixInstructions,
  mergeConfirmations,
  opsOf,
  recordSuggestion,
  rememberAction,
  rememberDecisions,
  selfCorrect,
  suggestionKey,
  suggestionStatus,
  bySource,
  type ArchitectAnalysis,
  type ArchitectIssue,
  type ConfirmationItem,
  type CorrectionResult,
  type LastAction,
  type OpLogEntry,
  type RequirementSpec,
  type WorkspaceView,
} from '../ai/architect'
import type { GeniSelection } from '../selection'
import type { ConfigModel } from '../config/model'
import { recordsOfModule } from '../config/storePort'
import { useGeniusStore } from '../state/geniusStore'
import type { Proposal, ProposalArchitect } from '../state/types'
import type { FragmentRequest } from './fragment-repair'

/**
 * The client half of the architect pipeline (the browser holds the workspace, so analysis, self-correction, memory and the
 * operation log live here; the server only builds the model call). Everything that touches a store is in this file;
 * everything it calls in `ai/architect` is pure.
 *
 *   start      normalise the request against the LIVE workspace + memory, decide, plan, build the master prompt, remember
 *   correct    after the existing 6-stage validation passes: check the explicit requirements, relationships, field types,
 *              unsupported operations and duplicates; ask the model for fixes of ONLY the affected parts (bounded)
 *   report     what goes on the proposal: decisions, offered suggestions, unmet requirements, confirmations
 *   settle     approved / rejected suggestions and the operation log, when the person decides
 */
export interface ArchitectRun {
  workspaceId: ID
  analysis: ArchitectAnalysis
  spec: RequirementSpec
  /** user part of the master prompt (sections 5-23) */
  brief: string
  selection?: GeniSelection
  /** everything the person pointed at in the preview (several allowed) */
  selections?: GeniSelection[]
  /** the workspace the checks run against */
  workspace: WorkspaceView
  /** what the selections and the brief resolve against, when that is not the saved workspace (an unpublished design being refined) */
  view?: WorkspaceView
  at: string
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** What the request did, in the shape memory keeps so "the same for modules" can be resolved next time. */
export function lastActionOf(spec: RequirementSpec): LastAction {
  const first = [...spec.fields, ...spec.modules, ...spec.forms, ...spec.workflows, ...spec.dashboards, ...spec.roles].find((i) => i.source === 'explicit' && !i.negated)
  return { requestType: spec.requestType, subjectKind: first?.category, subject: first?.name, fieldType: first?.fieldType, required: first?.required, module: first?.module }
}

export interface StartInput {
  workspaceId: ID
  request: string
  cfg: ConfigModel
  selection?: GeniSelection
  selections?: GeniSelection[]
  /** resolve selections and write the brief against this instead of `cfg` (an unpublished design being refined) */
  view?: WorkspaceView
  answeredIds?: Iterable<string>
  knownCurrency?: string
  now?: Date
}

/** Stages 1-5 against the live workspace, then remember what was decided. Never throws: a failure means "no brief", the request still runs. */
export function startArchitect(i: StartInput): ArchitectRun | undefined {
  try {
    const g = useGeniusStore.getState()
    const memory = g.architectOf(i.workspaceId)
    const at = (i.now ?? new Date()).toISOString()
    const basis = i.view ?? i.cfg
    const selections = i.selections?.length ? i.selections : i.selection ? [i.selection] : undefined
    const analysis = analyzeRequest({ text: i.request, workspace: basis, memory, knownCurrency: i.knownCurrency, answeredIds: i.answeredIds, selection: selections?.[0], selections })
    const brief = briefFor(analysis, { workspace: basis, selection: selections?.[0], selections, memory }).user
    g.patchArchitect(i.workspaceId, (m) => {
      let next = rememberDecisions(m, analysis.decisions.records, at, i.request)
      for (const s of suggestionsOf(analysis.spec)) if (!suggestionStatus(next, s.key)) next = recordSuggestion(next, s.key, s.label, 'offered', at)
      return rememberAction(next, lastActionOf(analysis.spec))
    })
    return { workspaceId: i.workspaceId, analysis, spec: analysis.spec, brief, selection: selections?.[0], selections, workspace: i.cfg, view: i.view, at }
  } catch {
    return undefined
  }
}

/** Inferred and recommended items: what the person did not ask for in so many words. They are approved or rejected with the proposal. */
export const suggestionsOf = (spec: RequirementSpec): { key: string; label: string }[] => {
  const { inferred, recommendations } = bySource(spec)
  return [...inferred, ...recommendations].filter((i) => !i.existing).map((i) => ({ key: suggestionKey(i), label: clip(`${i.category} ${i.name}${i.module ? ` (${i.module})` : ''}`, 80) })).slice(0, 40)
}

// ---- self-correction ----------------------------------------------------------------------------------------------------------------

export interface CorrectInput {
  run: ArchitectRun
  kind: 'blueprint' | 'patch'
  raw: unknown
  /** the existing 6-stage validator: a correction that breaks it is discarded */
  isValid: (raw: unknown) => boolean
  /** re-stamp ids / revision / provenance and normalise, as for every model answer */
  prepare: (raw: unknown) => unknown
  askFragments: (fragments: FragmentRequest[]) => Promise<{ path: string; valueJson: string }[] | undefined>
  askFull: (raw: unknown, issues: ArchitectIssue[], brief: string) => Promise<unknown | undefined>
  max?: number
}

/** The architect checks on a design that already passed schema validation. Pure apart from reading `run`. */
export const checkAgainst = (run: ArchitectRun, kind: 'blueprint' | 'patch', raw: unknown): ArchitectIssue[] => checkDesign({ kind, raw, spec: run.spec, workspace: run.workspace })

/** Bounded loop: only the affected parts are re-asked, at most `max` (default 3) times, and what is still unmet is reported, not hidden. */
export async function architectCorrect(i: CorrectInput): Promise<CorrectionResult> {
  let attempt = 0
  const memory = useGeniusStore.getState().architectOf(i.run.workspaceId)
  return selfCorrect(i.raw, {
    check: (raw) => checkAgainst(i.run, i.kind, raw),
    isValid: i.isValid,
    prepare: i.prepare,
    max: i.max,
    fixFragments: (_raw, fragments) => i.askFragments(fragments),
    fixFull: (raw, issues) => {
      attempt += 1
      const brief = briefFor(i.run.analysis, { workspace: i.run.view ?? i.run.workspace, selection: i.run.selection, selections: i.run.selections, memory, attempt: attempt + 1, fixes: fixInstructions(issues) }).user
      return i.askFull(raw, issues, brief)
    },
  })
}

// ---- what goes on the proposal ---------------------------------------------------------------------------------------------------------

const probeFor = {
  recordCount: (moduleId: string) => recordsOfModule(moduleId).length,
  fieldHasData: (moduleId: string, fieldId: string) => recordsOfModule(moduleId).some((r) => (r.data as Record<string, unknown> | undefined)?.[fieldId] !== undefined && (r.data as Record<string, unknown>)[fieldId] !== '' && (r.data as Record<string, unknown>)[fieldId] !== null),
}

/** Removals and archives in a proposal that need an explicit yes: from its operations AND from what the compiler says it will remove. */
export function confirmationsOfProposal(p: Pick<Proposal, 'kind' | 'patch' | 'changes'>): ConfirmationItem[] {
  const ops = p.kind === 'patch' ? ((p.patch as { ops?: unknown[] } | undefined)?.ops ?? []) : []
  return mergeConfirmations(confirmationsFor(ops as never[], probeFor), p.changes)
}

export function reportFor(run: ArchitectRun, correction: CorrectionResult | undefined, proposal: Pick<Proposal, 'kind' | 'patch' | 'changes'>): ProposalArchitect {
  return {
    requestType: run.spec.requestType,
    industry: run.spec.industry ? `${run.spec.industry.label}${run.spec.industry.subcategory ? ` / ${run.spec.industry.subcategory.label}` : ''}` : undefined,
    decisions: run.analysis.decisions.records.slice(0, 30),
    suggestions: suggestionsOf(run.spec),
    unresolved: correction ? errorsOf(correction.unresolved).map((u) => clip(u.message, 200)) : [],
    corrections: correction?.attempts.length ?? 0,
    requiresConfirmation: confirmationsOfProposal(proposal),
  }
}

// ---- when the person decides --------------------------------------------------------------------------------------------------------------

/** Approve or reject the suggestions that came with a proposal, so they are not offered again the other way round. */
export function settleSuggestions(p: Proposal, status: 'approved' | 'rejected', at = new Date().toISOString()) {
  const list = p.architect?.suggestions ?? []
  if (!list.length) return
  useGeniusStore.getState().patchArchitect(p.workspaceId, (m) => list.reduce((acc, s) => recordSuggestion(acc, s.key, s.label, status, at), m))
}

/** Append a line to the workspace's operation log. `versionId` (when applied) is what `rollbackPlan` hands to the existing undo. */
export function logOperation(p: Proposal, e: Pick<OpLogEntry, 'status' | 'confirmed' | 'requiresConfirmation'> & { versionId?: string; revisionAfter?: string; actor: string }, at = new Date().toISOString()) {
  const raw = p.kind === 'build' ? p.blueprint : p.patch
  const entry: OpLogEntry = {
    id: `op_${p.id}_${e.status}`,
    workspaceId: p.workspaceId,
    at,
    actor: e.actor,
    request: clip(p.request, 300),
    kind: p.kind === 'build' ? 'build' : 'patch',
    ops: opsOf(p.kind === 'build' ? 'build' : 'patch', raw),
    status: e.status,
    confirmed: e.confirmed,
    requiresConfirmation: e.requiresConfirmation,
    versionId: e.versionId,
    revisionBefore: p.baseRevision,
    revisionAfter: e.revisionAfter,
    decisionIds: (p.architect?.decisions ?? []).map((d) => d.id),
    correlationId: p.correlationId,
  }
  useGeniusStore.getState().patchArchitect(p.workspaceId, (m) => ({ ...m, oplog: appendEntry(m.oplog, entry) }))
}
