import type { AssertInput, Fact, FactSource, LedgerPort, QueryInput } from '#/genius/memory/memstrata'
import type { CrmRepository } from '#/server/crm/repository'
import { ApiError } from '#/server/http'
import type { SchemaOp } from './schemaOps'

/** the part of a supabase-js client the ledger needs (the service role, because the ledger is written only by the server) */
export interface RpcClient { rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> }

/**
 * The Postgres ledger (migration 0850). The database functions are service-role only, so membership is checked HERE, against the
 * signed-in user's own repository, before any call: a user can only ever read or write the ledger of a workspace they belong to.
 */
export class PostgresLedger implements LedgerPort {
  constructor(private admin: RpcClient, private repo: Pick<CrmRepository, 'listWorkspaces'>) {}

  private async member(ws: string) {
    const w = (await this.repo.listWorkspaces()).find((x) => x.id === ws)
    if (!w) throw new ApiError(404, 'workspace_not_found', 'That workspace does not exist or you are not a member.', { details: {} })
    return w
  }
  private async call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await this.admin.rpc(fn, args)
    if (error) throw new ApiError(500, 'ledger_failed', `The memory ledger could not complete that (${error.message}).`, { details: {} })
    return data as T
  }

  async assert(ws: string, f: AssertInput): Promise<Fact> {
    await this.member(ws)
    return this.call<Fact>('memstrata_assert', { p_workspace: ws, p_subject: f.subject, p_predicate: f.predicate, p_value: f.value ?? null, p_kind: f.kind ?? 'fact', p_valid_from: f.validFrom ?? null, p_source: f.source ?? 'genius', p_source_ref: f.sourceRef ?? null, p_actor: f.actor ?? null, p_confidence: f.confidence ?? 1 })
  }
  async retract(ws: string, k: { subject: string; predicate: string; validFrom?: string; source?: FactSource; sourceRef?: string; actor?: string }) {
    await this.member(ws)
    return this.call<{ retracted: number }>('memstrata_retract', { p_workspace: ws, p_subject: k.subject, p_predicate: k.predicate, p_valid_from: k.validFrom ?? null, p_source: k.source ?? 'genius', p_source_ref: k.sourceRef ?? null, p_actor: k.actor ?? null })
  }
  async query(ws: string, q: QueryInput = {}): Promise<Fact[]> {
    await this.member(ws)
    return this.call<Fact[]>('memstrata_query', { p_workspace: ws, p_subject: q.subject ?? null, p_predicate: q.predicate ?? null, p_valid_at: q.validAt ?? null, p_known_at: q.knownAt ?? null, p_kind: q.kind ?? null, p_limit: q.limit ?? 200 })
  }
  async history(ws: string, subject: string, predicate?: string): Promise<Fact[]> {
    await this.member(ws)
    return this.call<Fact[]>('memstrata_history', { p_workspace: ws, p_subject: subject, p_predicate: predicate ?? null })
  }
}

/**
 * What an applied plan teaches the ledger: the structure that now exists, with the run that created it as provenance. Best effort by
 * design: the ledger describes the CRM, it never decides whether a change succeeded, so a ledger failure never fails a run.
 */
export async function recordAppliedPlan(ledger: LedgerPort, ws: string, ops: SchemaOp[], ctx: { runId?: string; userId: string; applied: ReadonlySet<string> }): Promise<number> {
  const base = { kind: 'schema' as const, source: 'genius' as const, sourceRef: ctx.runId, actor: ctx.userId }
  let n = 0
  for (const o of ops) {
    if (!ctx.applied.has(o.id)) continue
    try {
      switch (o.op) {
        case 'module.create': await ledger.assert(ws, { ...base, subject: `module:${o.module.id}`, predicate: 'schema', value: { name: o.module.name, fields: o.module.fields.map((f) => ({ id: f.id, type: f.type })) } }); break
        case 'field.add': case 'formula.create': {
          const f = o.op === 'field.add' ? { id: o.field.id, type: o.field.type } : { id: o.field.id, type: 'formula' }
          await ledger.assert(ws, { ...base, subject: `module:${o.moduleId}`, predicate: `field:${f.id}`, value: f }); break
        }
        case 'field.delete': await ledger.retract(ws, { subject: `module:${o.moduleId}`, predicate: `field:${o.fieldId}`, source: 'genius', sourceRef: ctx.runId, actor: ctx.userId }); break
        case 'form.create': await ledger.assert(ws, { ...base, subject: `module:${o.form.moduleId}`, predicate: `form:${o.form.id}`, value: { name: o.form.name, fieldIds: o.form.fieldIds } }); break
        case 'view.create': await ledger.assert(ws, { ...base, subject: `module:${o.view.moduleId}`, predicate: `view:${o.view.id}`, value: { name: o.view.name, type: o.view.type } }); break
        case 'pipeline.create': await ledger.assert(ws, { ...base, subject: `module:${o.pipeline.moduleId}`, predicate: `pipeline:${o.pipeline.id}`, value: { name: o.pipeline.name, stageFieldId: o.pipeline.stageFieldId } }); break
        case 'dashboard.create': await ledger.assert(ws, { ...base, subject: `dashboard:${o.dashboard.id}`, predicate: 'schema', value: { name: o.dashboard.name, widgets: o.dashboard.widgets.length } }); break
        case 'workflow.create': await ledger.assert(ws, { ...base, kind: 'decision', subject: `module:${o.workflow.moduleId}`, predicate: `workflow:${o.workflow.id}`, value: { name: o.workflow.name, enabled: false } }); break
        case 'dataflow.create': await ledger.assert(ws, { ...base, kind: 'decision', subject: `module:${o.flow.target.objectId}`, predicate: `dataflow:${o.flow.id}`, value: { name: o.flow.name, from: `${o.flow.source.objectId}.${o.flow.source.fieldId}`, to: `${o.flow.target.objectId}.${o.flow.target.fieldId}`, enabled: false } }); break
        case 'dataflow.activate': {
          // the flow was created in this plan or earlier: find its target module from the plan, else leave the earlier record as it is
          const made = ops.find((x) => x.op === 'dataflow.create' && x.flow.id === o.flowId)
          if (made && made.op === 'dataflow.create') await ledger.assert(ws, { ...base, kind: 'decision', subject: `module:${made.flow.target.objectId}`, predicate: `dataflow:${made.flow.id}`, value: { name: made.flow.name, from: `${made.flow.source.objectId}.${made.flow.source.fieldId}`, to: `${made.flow.target.objectId}.${made.flow.target.fieldId}`, enabled: true } })
          break
        }
        case 'records.create': break
      }
      n++
    } catch { /* never fail the run because the ledger could not be written */ }
  }
  return n
}
