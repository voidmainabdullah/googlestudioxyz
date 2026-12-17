import type { ReadCapability } from '#/genius/plan/capabilities'

/**
 * The agents behind Genius. Genius Core is the only thing a person talks to; these are its backend specialists, each with a narrow
 * job, the operations it may propose, and the permissions it needs. They are not separate AI pipelines: plan agents use the one
 * proposal step (src/server/genius/propose.ts) with their scope; read agents use the existing capability agents
 * (src/server/genius/capabilityAgents.ts); nothing an agent produces changes anything by itself. Every change goes through the one
 * execution layer (approval hash, per-action authorization, ordered execution, database read-back).
 */
export type AgentId = 'schema' | 'struct' | 'data' | 'dataflow' | 'automation' | 'integration' | 'testing' | 'verification' | 'analytics' | 'reporting'

export interface AgentSpec {
  id: AgentId
  label: string
  /** plan: proposes operations (approved, then executed) · read: answers from data, changes nothing · external: checks a connection first */
  mode: 'plan' | 'read' | 'external'
  /** the operations a plan agent may propose; anything else it returns is dropped */
  ops: readonly string[]
  /** the capability a read agent runs as */
  capability?: ReadCapability
  /** permissions the person needs for this agent's work (checked before delegating, and again by the execution layer on every action) */
  permissions: readonly string[]
  /** order of work: lower ranks finish first and their results are what higher ranks build on */
  rank: number
  /** read agents work after the changes are applied and read back */
  phase: 'before' | 'after'
  /** what the agent is told about its part */
  brief: string
}

export const ROSTER: readonly AgentSpec[] = [
  { id: 'schema', label: 'Schema agent', mode: 'plan', ops: ['module.create', 'dashboard.create', 'form.create', 'view.create', 'pipeline.create'], permissions: ['schema.manage'], rank: 1, phase: 'before', brief: 'Design NEW modules (with their fields and relationships), dashboards, forms, views and pipelines.' },
  { id: 'struct', label: 'Struct agent', mode: 'plan', ops: ['field.add', 'field.delete', 'formula.create'], permissions: ['schema.manage'], rank: 2, phase: 'before', brief: 'Change the structure of modules that already exist: add or remove fields and links.' },
  { id: 'dataflow', label: 'Data Flow agent', mode: 'plan', ops: ['dataflow.create', 'dataflow.activate'], permissions: ['workflows.manage'], rank: 3, phase: 'before', brief: 'Keep one field in sync with another through a data flow (created disabled; activated only when the person asks).' },
  { id: 'automation', label: 'Automation agent', mode: 'plan', ops: ['workflow.create'], permissions: ['workflows.manage'], rank: 3, phase: 'before', brief: 'Create automations (always disabled until the person turns them on).' },
  { id: 'data', label: 'Data agent', mode: 'plan', ops: ['records.create'], permissions: ['records.create'], rank: 3, phase: 'before', brief: 'Add the records the person gave. Never invent data.' },
  { id: 'integration', label: 'Integration agent', mode: 'external', ops: [], permissions: [], rank: 4, phase: 'before', brief: 'Check that the connection exists and has the permissions an action through it needs.' },
  { id: 'testing', label: 'Testing agent', mode: 'read', ops: [], capability: 'test', permissions: [], rank: 5, phase: 'after', brief: 'Dry-run flows on a real record without writing anything.' },
  { id: 'verification', label: 'Verification agent', mode: 'read', ops: [], capability: 'verify', permissions: [], rank: 6, phase: 'after', brief: 'Read the saved state back from the database and check it against what was approved.' },
  { id: 'analytics', label: 'Analytics agent', mode: 'read', ops: [], capability: 'analytics', permissions: [], rank: 7, phase: 'after', brief: 'Compute figures from the data with tools.' },
  { id: 'reporting', label: 'Reporting agent', mode: 'read', ops: [], capability: 'report', permissions: [], rank: 8, phase: 'after', brief: 'Write the report from tool results only.' },
] as const

export const agentById = (id: AgentId): AgentSpec => ROSTER.find((a) => a.id === id)!
