import type { DataFlowInput } from '#/engine/dataflow'
import { DataFlowService } from '#/server/dataflow/service'
import type { CrmRepository } from '#/server/crm/repository'

/**
 * Schema catalogue tools for Genius: objects, stable field ids with types and options, relationships, data flows, impact of a
 * field deletion, flow run logs and a flow dry run. All read-only, all executed as the signed-in member through the database
 * functions (schema.read / audit.read are enforced there), so Genius never sees more of the schema than the member can.
 */
export const CATALOG_TOOL_NAMES = ['catalog_objects', 'catalog_fields', 'catalog_relationships', 'catalog_flows', 'field_impact', 'dataflow_runs', 'test_dataflow'] as const
export type CatalogToolName = (typeof CATALOG_TOOL_NAMES)[number]
export const isCatalogTool = (n: string): n is CatalogToolName => (CATALOG_TOOL_NAMES as readonly string[]).includes(n)

const norm = (s: string) => s.trim().toLowerCase().replace(/[\s_-]+/g, ' ')

export class SchemaCatalogTools {
  readonly flows: DataFlowService

  constructor(repo: CrmRepository, workspaceId: string, flows?: DataFlowService) {
    this.flows = flows ?? new DataFlowService(repo, workspaceId)
  }

  /** resolves an object by id or (unambiguous) name */
  private async objectId(ref: string): Promise<string> {
    const cat = await this.flows.catalog()
    const hit = cat.object(ref) ?? cat.objects.find((o) => norm(o.name) === norm(ref))
    if (!hit) throw Object.assign(new Error(`There is no object called “${ref}”. Objects: ${cat.objects.map((o) => o.name).join(', ') || 'none'}.`), { code: 'object_not_found' })
    return hit.id
  }

  async run(name: CatalogToolName, a: Record<string, any>): Promise<unknown> {
    const cat = await this.flows.catalog()
    switch (name) {
      case 'catalog_objects':
        return cat.objects.map((o) => ({ id: o.id, name: o.name, fields: o.fields.length, links: o.fields.filter((f) => f.relation).map((f) => ({ fieldId: f.id, to: f.relation!.objectId, cardinality: f.relation!.cardinality })) }))
      case 'catalog_fields': {
        const o = cat.object(await this.objectId(a.object))!
        return { object: { id: o.id, name: o.name }, fields: o.fields.map((f) => ({ id: f.id, label: f.label, type: f.type, ...(f.options ? { options: f.options } : {}), ...(f.relation ? { linksTo: f.relation.objectId, cardinality: f.relation.cardinality } : {}), ...(f.formula ? { formula: f.formula } : {}), ...(f.required ? { required: true } : {}) })) }
      }
      case 'catalog_relationships':
        return cat.relationships()
      case 'catalog_flows':
        return cat.flows.map((f) => ({ id: f.id, name: f.name, version: f.version, enabled: f.enabled, source: f.source, target: f.target, trigger: f.trigger.type, value: f.value.kind }))
      case 'field_impact':
        return this.flows.impact({ objectId: await this.objectId(a.object), fieldId: String(a.fieldId) })
      case 'dataflow_runs':
        return (await this.flows.runs(a.flowId ?? null, Math.min(Number(a.limit ?? 20), 50))).map((r) => ({ flowId: r.flowId, status: r.status, reason: r.reason, error: r.error, record: r.sourceRecordId, changes: r.changes, at: r.finishedAt }))
      case 'test_dataflow': {
        const res = await this.flows.dryRun({ flowId: a.flowId, flow: a.flow as DataFlowInput | undefined, recordId: String(a.recordId), cascade: !!a.cascade })
        return { dryRun: true, nothingWritten: true, valid: res.validation.ok, errors: res.validation.errors, warnings: res.validation.warnings, runs: res.runs.map((r) => ({ flowId: r.flowId, status: r.status, reason: r.reason, error: r.error, changes: r.changes })) }
      }
    }
  }
}
