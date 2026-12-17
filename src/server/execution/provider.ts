/** One execution-provider interface; Cloudflare Workflows and Temporal are alternative runtimes. */
export type RuntimeProvider = 'inline' | 'cloudflare_workflows' | 'temporal'

export interface ExecutionRequest {
  executionId: string
  workspaceId: string
  workflowType: string
  workflowVersion: number
  idempotencyKey: string
  payload: unknown
  traits: { longRunning: boolean; crossSystem: boolean; needsApprovalWait: boolean; workerNative: boolean }
}
export interface ExecutionRecord {
  executionId: string
  provider: RuntimeProvider
  providerExecutionId: string
  workspaceId: string
  workflowType: string
  workflowVersion: number
  idempotencyKey: string
  state: 'running' | 'completed' | 'failed' | 'cancelled'
}
export interface ExecutionProvider {
  readonly name: RuntimeProvider
  start(req: ExecutionRequest): Promise<{ providerExecutionId: string }>
  cancel(providerExecutionId: string): Promise<void>
}
export interface ProviderFlags { cloudflare: boolean; temporal: boolean }

/** Deterministic: same traits and flags always select the same single runtime. */
export function selectProvider(t: ExecutionRequest['traits'], flags: ProviderFlags): RuntimeProvider {
  if (t.crossSystem || (t.longRunning && !t.workerNative)) return flags.temporal ? 'temporal' : 'inline'
  if (t.workerNative || t.longRunning || t.needsApprovalWait) return flags.cloudflare ? 'cloudflare_workflows' : flags.temporal && !t.workerNative ? 'temporal' : 'inline'
  return 'inline'
}

export interface ExecutionStore {
  find(workspaceId: string, idempotencyKey: string): Promise<ExecutionRecord | null>
  insert(r: ExecutionRecord): Promise<void>
}

/**
 * Starts a run exactly once per (workspace, idempotencyKey). A repeated request returns the existing record and
 * never re-selects a runtime, so a run cannot switch providers or start twice.
 */
export async function startExecution(req: ExecutionRequest, flags: ProviderFlags, providers: Partial<Record<RuntimeProvider, ExecutionProvider>>, store: ExecutionStore): Promise<ExecutionRecord> {
  const existing = await store.find(req.workspaceId, req.idempotencyKey)
  if (existing) return existing
  const provider = selectProvider(req.traits, flags)
  const impl = providers[provider]
  if (!impl) throw new Error(`provider ${provider} selected but not connected`)
  const { providerExecutionId } = await impl.start(req)
  const rec: ExecutionRecord = { executionId: req.executionId, provider, providerExecutionId, workspaceId: req.workspaceId, workflowType: req.workflowType, workflowVersion: req.workflowVersion, idempotencyKey: req.idempotencyKey, state: 'running' }
  await store.insert(rec)
  return rec
}
