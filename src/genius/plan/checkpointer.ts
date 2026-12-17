import type { RunnableConfig } from '@langchain/core/runnables'
import { BaseCheckpointSaver, type Checkpoint, type CheckpointListOptions, type CheckpointMetadata, type CheckpointTuple, type PendingWrite } from '@langchain/langgraph-checkpoint'
import type { RpcLike } from '#/server/execution/grants'

/**
 * Durable LangGraph checkpoints through service-role RPCs (no Node-only driver, so it runs in a Worker). Tenant isolation: every
 * thread id must be `<workspaceId>:<id>` and the workspace is required in the config. Only graph state is stored (request text,
 * typed plan, statuses); credentials never enter graph state. list() yields the latest checkpoint only (no time travel).
 */
type Blob = [string, Uint8Array]
const enc = ([t, b]: Blob) => `${t}|${btoa(String.fromCharCode(...b))}`
const dec = (s: string): Blob => { const i = s.indexOf('|'); return [s.slice(0, i), Uint8Array.from(atob(s.slice(i + 1)), (c) => c.charCodeAt(0))] }

export class RpcCheckpointSaver extends BaseCheckpointSaver {
  constructor(private readonly db: RpcLike) { super() }
  private ids(config: RunnableConfig) {
    const c = (config.configurable ?? {}) as { thread_id?: string; checkpoint_ns?: string; checkpoint_id?: string; workspace_id?: string }
    if (!c.thread_id || !c.workspace_id || !c.thread_id.startsWith(`${c.workspace_id}:`)) throw new Error('checkpoint config needs workspace_id and a thread_id prefixed with it')
    return { thread: c.thread_id, ns: c.checkpoint_ns ?? '', id: c.checkpoint_id, ws: c.workspace_id }
  }
  private async rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await this.db.rpc(fn, args)
    if (error) throw new Error(`checkpoint store error (${fn})`)
    return data as T
  }
  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const { thread, ns, id, ws } = this.ids(config)
    const r = await this.rpc<{ checkpoint_id: string; parent_id: string | null; checkpoint: string; metadata: string; writes: { task_id: string; channel: string; value: string }[] } | null>('zedue_ckpt_get', { p_thread: thread, p_ns: ns, p_id: id ?? null })
    if (!r) return undefined
    const cfg = (cid: string) => ({ configurable: { thread_id: thread, checkpoint_ns: ns, checkpoint_id: cid, workspace_id: ws } })
    return {
      config: cfg(r.checkpoint_id),
      checkpoint: (await this.serde.loadsTyped(...dec(r.checkpoint))) as Checkpoint,
      metadata: (await this.serde.loadsTyped(...dec(r.metadata))) as CheckpointMetadata,
      parentConfig: r.parent_id ? cfg(r.parent_id) : undefined,
      pendingWrites: await Promise.all(r.writes.map(async (w) => [w.task_id, w.channel, await this.serde.loadsTyped(...dec(w.value))] as [string, string, unknown])),
    }
  }
  async *list(config: RunnableConfig, _options?: CheckpointListOptions): AsyncGenerator<CheckpointTuple> {
    const t = await this.getTuple({ configurable: { ...(config.configurable ?? {}), checkpoint_id: undefined } })
    if (t) yield t
  }
  async put(config: RunnableConfig, checkpoint: Checkpoint, metadata: CheckpointMetadata): Promise<RunnableConfig> {
    const { thread, ns, id: parent, ws } = this.ids(config)
    await this.rpc('zedue_ckpt_put', { p_thread: thread, p_ns: ns, p_id: checkpoint.id, p_parent: parent ?? null, p_ws: ws, p_checkpoint: enc(await this.serde.dumpsTyped(checkpoint)), p_metadata: enc(await this.serde.dumpsTyped(metadata)) })
    return { configurable: { thread_id: thread, checkpoint_ns: ns, checkpoint_id: checkpoint.id, workspace_id: ws } }
  }
  async putWrites(config: RunnableConfig, writes: PendingWrite[], taskId: string): Promise<void> {
    const { thread, ns, id } = this.ids(config)
    if (!id) throw new Error('putWrites needs a checkpoint id')
    const rows = await Promise.all(writes.map(async ([channel, value], idx) => ({ idx, channel, value: enc(await this.serde.dumpsTyped(value)) })))
    await this.rpc('zedue_ckpt_put_writes', { p_thread: thread, p_ns: ns, p_id: id, p_task: taskId, p_writes: rows })
  }
  async deleteThread(threadId: string): Promise<void> {
    await this.rpc('zedue_ckpt_delete_thread', { p_thread: threadId })
  }
}
