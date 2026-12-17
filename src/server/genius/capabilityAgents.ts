import { validateWithGraph } from '#/engine/dataflow'
import type { CapabilityAgents, CapabilityReadResult, IntegrationNeed, IntegrationStatus, ReadCapability } from '#/genius/plan/capabilities'
import type { CrmRepository } from '#/server/crm/repository'
import { DataFlowService } from '#/server/dataflow/service'
import { ApiError } from '#/server/http'

/** RPCs a read-only agent may call: reads only, each still permission-checked in SQL as the signed-in user */
export const READ_ONLY_RPCS: ReadonlySet<string> = new Set([
  'crm_list_workspaces', 'crm_members_list', 'crm_snapshot', 'crm_changes_since', 'crm_get_record', 'crm_get_module', 'crm_get_object',
  'crm_records_query', 'crm_records_aggregate', 'crm_related_records', 'crm_record_history', 'crm_migration_runs_list',
  'crm_dataflow_list', 'crm_dataflow_get', 'crm_dataflow_versions_list', 'crm_dataflow_runs_list', 'crm_schema_snapshot_list', 'crm_schema_snapshot_get',
])

/**
 * The repository as the read-only agents see it: every method still works, but any RPC outside READ_ONLY_RPCS is refused
 * before it reaches the database. Repository methods call `this.call`, so routing `call` through the proxy covers all of them.
 */
export function readOnlyRepo(repo: CrmRepository): CrmRepository {
  const call = async (fn: string, args?: Record<string, unknown>) => {
    if (!READ_ONLY_RPCS.has(fn)) throw new ApiError(403, 'read_only', 'This is a read-only request, so nothing can be changed. Ask for the change directly to get a plan to approve.', { details: { fn } })
    return repo.call(fn, args)
  }
  return new Proxy(repo, {
    get(target, prop, receiver) {
      if (prop === 'call') return call
      return Reflect.get(target, prop, receiver)
    },
  })
}

const INSTRUCTIONS: Record<Exclude<ReadCapability, 'test' | 'verify'>, string> = {
  summary: 'Give a short summary (a few sentences and at most 5 bullet points) based only on figures from your tools.',
  analytics: 'Answer with analytics: the key metrics, totals and breakdowns from your tools, with the numbers. Do not guess figures.',
  report: 'Write a report with a title, key figures, a short breakdown and notable items, using only tool results.',
  full_report: 'Write a full report: overview, every relevant module with its key figures, breakdowns, trends, data-flow health and open issues. Use only tool results and say when data is missing.',
  analyze: 'Analyse the question: find the cause or pattern using the data from your tools, show the evidence, and suggest (do not make) changes.',
}

export interface CapabilityAgentDeps {
  repo: CrmRepository
  workspaceId: string
  /** the existing read-only data assistant; it must be given the read-only repository */
  answer: (prompt: string) => Promise<CapabilityReadResult>
  /** integrations the user could connect: id, display name and the scopes an action through it needs */
  connectors?: { id: string; name: string; scopes: string[] }[]
  /** the user's connection for a provider, or null */
  connection?: (provider: string) => Promise<{ status: string; scopes: string[] } | null>
}

const lines = (xs: string[]) => xs.map((x) => `- ${x}`).join('\n')
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function capabilityAgents(d: CapabilityAgentDeps): CapabilityAgents {
  const repo = readOnlyRepo(d.repo)
  const flows = () => new DataFlowService(repo, d.workspaceId)

  async function verify(): Promise<string> {
    const s = flows()
    const cat = await s.catalog(true)
    if (!cat.flows.length) return 'There are no data flows in this workspace, so there is nothing to verify.'
    const out: string[] = []
    for (const f of cat.flows) {
      const v = validateWithGraph(f, cat.flows.filter((x) => x.enabled && x.id !== f.id), cat)
      out.push(`${f.name} (${f.id}, v${f.version}, ${f.enabled ? 'active' : 'disabled'}): ${v.ok ? 'valid' : `INVALID: ${v.errors.join('; ')}`}${v.warnings.length ? `; warnings: ${v.warnings.join('; ')}` : ''}`)
    }
    const runs = await s.runs(null, 200).catch(() => [])
    const failed = runs.filter((r) => r.status === 'dead_letter')
    const retrying = runs.filter((r) => r.status === 'retry')
    return `Verified ${cat.flows.length} data flow${cat.flows.length === 1 ? '' : 's'} against the current schema (nothing was changed):\n${lines(out)}\nRecent runs: ${runs.length} checked, ${failed.length} failed permanently, ${retrying.length} waiting to retry.${failed.length ? `\n${lines(failed.slice(0, 10).map((r) => `${r.flowId} on ${r.sourceRecordId}: ${r.error ?? 'failed'}`))}` : ''}`
  }

  async function test(request: string): Promise<string> {
    const s = flows()
    const all = await s.list()
    const named = all.filter((f) => new RegExp(`\\b(${escapeRe(f.id)}|${escapeRe(f.name)})\\b`, 'i').test(request))
    const picked = named.length ? named : all.length === 1 ? all : []
    if (!picked.length) return all.length ? `Which data flow should I test? ${all.map((f) => f.name).join(', ')}. Nothing was changed.` : 'There are no data flows to test yet.'
    const out: string[] = []
    for (const f of picked.slice(0, 5)) {
      const idMatch = request.match(/\b(rec|r)_[A-Za-z0-9_-]+\b/)
      let recordId = idMatch?.[0]
      if (!recordId) recordId = ((await repo.queryRecords(d.workspaceId, f.source.objectId, { limit: 1 })).records[0] as { id?: string } | undefined)?.id
      if (!recordId) { out.push(`${f.name}: no ${f.source.objectId} record to test with.`); continue }
      const r = await s.dryRun({ flowId: f.id, recordId, cascade: true }).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
      if ('error' in r) { out.push(`${f.name}: ${r.error}`); continue }
      if (!r.validation.ok) { out.push(`${f.name}: invalid (${r.validation.errors.join('; ')})`); continue }
      out.push(`${f.name} on ${recordId}: ${r.runs.map((x) => `${x.status}${x.changes?.length ? ` ${x.changes.map((c) => `${c.recordId}.${c.fieldId}: ${JSON.stringify(c.before)} -> ${JSON.stringify(c.after)}`).join(', ')}` : ''}${x.reason ? ` (${x.reason})` : ''}`).join('; ') || 'nothing would change'}`)
    }
    return `Test mode (dry run): nothing was written, logged or sent.\n${lines(out)}`
  }

  const agents: CapabilityAgents = {
    read: async (capability, request) => {
      if (capability === 'verify') return verify()
      if (capability === 'test') return test(request)
      return d.answer(`${INSTRUCTIONS[capability]} This is read-only: do not change anything.\n\n${request}`)
    },
  }
  if (d.connectors && d.connection) {
    const connectors = d.connectors
    const connection = d.connection
    agents.integration = {
      detect: (request): IntegrationNeed | null => {
        const words = (c: { id: string; name: string }) => [c.id, c.id.replace(/_/g, ' '), c.name].map(escapeRe).join('|')
        const hit = connectors.find((c) => new RegExp(`\\b(${words(c)})\\b`, 'i').test(request))
        return hit ? { provider: hit.id, scopes: hit.scopes } : null
      },
      check: async (need): Promise<IntegrationStatus> => {
        const row = await connection(need.provider)
        if (!row) return { connected: false, status: 'not_connected', missingScopes: need.scopes }
        const granted = new Set(row.scopes)
        return { connected: row.status === 'connected', status: row.status, missingScopes: need.scopes.filter((x) => !granted.has(x)) }
      },
    }
  }
  return agents
}
