import type { GeniSelection } from '../../selection'
import { decideAll, type DecisionPlan } from './decision'
import { masterPrompt, type MasterPrompt } from './master-prompt'
import type { ArchitectMemory } from './memory'
import { normalizeRequest, type NormalizeInput } from './normalize'
import { buildPlan, type Plan } from './planner'
import type { RequirementSpec, WorkspaceView } from './types'

export * from './architect-validate'
export * from './decision'
export * from './industry-library'
export * from './master-prompt'
export * from './memory'
export * from './normalize'
export * from './oplog'
export * from './planner'
export * from './types'

/** Everything the pipeline knows about a request before the model is called. */
export interface ArchitectAnalysis {
  spec: RequirementSpec
  decisions: DecisionPlan
  plan: Plan
}

/** Stages 1, 3 and 5 in one call: normalise the request, decide what to do about each open point, plan the work. Pure. */
export function analyzeRequest(input: NormalizeInput): ArchitectAnalysis {
  const spec = normalizeRequest(input)
  return { spec, decisions: decideAll(spec), plan: buildPlan(spec, input.workspace) }
}

/** Stage 4 for an analysis: the master prompt (all 23 sections) and its cache-friendly projection. */
export function briefFor(a: ArchitectAnalysis, opts: { workspace?: WorkspaceView; selection?: GeniSelection; selections?: GeniSelection[]; memory?: Partial<ArchitectMemory>; attempt?: number; fixes?: string[]; maxChars?: number } = {}): MasterPrompt {
  return masterPrompt({ spec: a.spec, plan: a.plan, decisions: a.decisions, ...opts })
}
