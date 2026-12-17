import { Client, Connection, WorkflowIdConflictPolicy } from '@temporalio/client'
import { TASK_QUEUE, type ExecuteInput } from './contracts.ts'

export async function connect(address = process.env.TEMPORAL_ADDRESS ?? 'localhost:7233', namespace = process.env.TEMPORAL_NAMESPACE ?? 'default') {
  return new Client({ connection: await Connection.connect({ address }), namespace })
}
/** workflowId = run id: a duplicate start attaches to the existing execution instead of creating a second one. */
export const startRun = (c: Client, input: ExecuteInput) =>
  c.workflow.start('executeApprovedRun', { taskQueue: TASK_QUEUE, workflowId: `run-${input.runId}`, args: [input], workflowIdConflictPolicy: WorkflowIdConflictPolicy.USE_EXISTING, memo: { workspaceId: input.workspaceId } })
