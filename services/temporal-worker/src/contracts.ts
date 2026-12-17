export const TASK_QUEUE = 'zedue-genius'
/** What a runtime knows about an action: identity and ordering only. The operation itself stays in the server's stored, hashed plan. */
export interface WorkflowAction { id: string; type: string; dependsOn: string[]; idempotencyKey: string }
export interface ExecuteInput { runId: string; workspaceId: string; planHash: string; /** single-use, claim-only, expires in minutes */ bootstrapToken: string; actions: WorkflowAction[] }
export interface ActionOutcome { id: string; status: 'done' | 'failed' | 'blocked'; error?: string }
export interface ExecuteOutput { runId: string; workspaceId: string; outcomes: ActionOutcome[]; lifecycle: string }
export interface ActionResult { status: string; error?: string }
