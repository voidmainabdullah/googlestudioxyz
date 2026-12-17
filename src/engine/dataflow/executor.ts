import type { ChangeEvent, DataFlowDefinition, DataFlowRun, PlannedChange, RecordSnapshot, RunStatus } from './types'
import { SUPPORTED_EVENT_VERSIONS } from './types'
import { isToMany, type SchemaCatalog } from './catalog'
import { CoerceError, coerceToField, isBlank, sameValue } from './coerce'
import { evaluate, ExprError, rollupKey, type RollupRef } from './expr'
import { validateFlow, type CompiledFlow } from './validate'

/**
 * Data flow executor. For one record change event:
 *   detect changed fields -> validate the flow -> resolve its targets -> evaluate conditions -> compute -> authorize
 *   -> apply through the record port (CrmRepository in production) -> verify by reading back -> log the run.
 * Each flow is isolated: one failing flow never stops the others. Every write carries a correlation id with the cascade depth
 * and the flows already in the chain, so cascades are bounded and loops are cut. Dry-run mode never writes, never claims and
 * never logs anywhere but the returned result.
 */

export interface RecordPort {
  get(workspaceId: string, recordId: string): Promise<RecordSnapshot | null>
  /** records of `objectId` whose link field `linkFieldId` points at `recordId` */
  linked(workspaceId: string, objectId: string, linkFieldId: string, recordId: string, toMany: boolean): Promise<RecordSnapshot[]>
  /** writes the patch at the target's version and returns the record as read back */
  write(workspaceId: string, target: RecordSnapshot, patch: Record<string, unknown>, mutationId: string): Promise<RecordSnapshot>
}

export type ClaimResult = 'new' | 'duplicate' | 'stale'

export interface ClaimInput {
  workspaceId: string
  flowId: string
  flowVersion: number
  idempotencyKey: string
  sourceRecordId: string
  sourceVersion: number
  eventId: string
}

export interface DataFlowStore {
  activeFlows(workspaceId: string): Promise<DataFlowDefinition[]>
  /** atomically records the idempotency key and the per-(flow, record) version watermark */
  claim(c: ClaimInput): Promise<ClaimResult>
  logRun(run: DataFlowRun): Promise<void>
  dueRetries?(limit: number): Promise<DataFlowRun[]>
}

export interface ExecutorDeps {
  store: DataFlowStore
  records: RecordPort
  /** the record port a flow reads and writes through (production: CrmRepository as the flow's activator); defaults to `records` */
  recordsFor?: (flow: DataFlowDefinition) => Promise<RecordPort>
  catalog: (workspaceId: string) => Promise<SchemaCatalog>
  /** may the flow's activator write this target right now? (the database checks again on the write) */
  authorize?: (flow: DataFlowDefinition, target: RecordSnapshot) => Promise<boolean>
  now?: () => Date
  newId?: () => string
  maxCascadeDepth?: number
  maxTargets?: number
}

export interface HandleOptions {
  dryRun?: boolean
  /** evaluate these flows instead of the active ones (tests, previews of unsaved flows) */
  flows?: DataFlowDefinition[]
  /** retry of an earlier run: claim is skipped and attempts continue from here */
  retry?: { runId: string; attempts: number }
  /** dry-run state: simulated writes, visible to later reads in the same preview */
  overlay?: Map<string, RecordSnapshot>
}

export interface HandleResult {
  runs: DataFlowRun[]
  /** changes this event caused, as events (cascades); in production the outbox emits them from the database */
  emitted: ChangeEvent[]
  rejected?: string
}

export const MAX_CASCADE_DEPTH = 5
export const DEFAULT_MAX_ATTEMPTS = 5
const MAX_TARGETS = 500

// ---------------------------------------------------------------- correlation (cascade depth + chain)
const fnv = (s: string) => {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(36).padStart(7, '0').slice(-6)
}
export const flowHash = (flowId: string) => fnv(flowId)

export interface Cascade {
  depth: number
  root: string
  chain: string[]
}

export function encodeCascade(c: Cascade): string {
  return `df1.${c.depth}.${c.root}.${c.chain.join('-')}`
}

export function decodeCascade(correlation: string | null | undefined, eventId: string): Cascade {
  const m = /^df1\.(\d+)\.([A-Za-z0-9_]{1,24})\.([a-z0-9-]*)$/.exec(correlation ?? '')
  if (!m) return { depth: 0, root: eventId.replace(/[^A-Za-z0-9_]/g, '').slice(-16) || 'root', chain: [] }
  return { depth: Number(m[1]), root: m[2], chain: m[3] ? m[3].split('-') : [] }
}

// ---------------------------------------------------------------- errors
class FlowFailure extends Error {
  constructor(public code: string, message: string, public retryable: boolean) {
    super(message)
  }
}

function classify(e: unknown): FlowFailure {
  if (e instanceof FlowFailure) return e
  if (e instanceof CoerceError) return new FlowFailure(e.code, e.message, false)
  if (e instanceof ExprError) return new FlowFailure(`expression_${e.code}`, e.message, false)
  const status = (e as { status?: unknown })?.status
  const code = String((e as { code?: unknown })?.code ?? 'error')
  const msg = e instanceof Error ? e.message : String(e)
  if (typeof status === 'number') return new FlowFailure(code, msg, status >= 500 || status === 409 || status === 429)
  return new FlowFailure(code, msg, true)
}

export const backoffSeconds = (attempts: number) => Math.min(3600, 30 * 2 ** Math.max(0, attempts - 1))

const toIds = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : isBlank(v) ? [] : [String(v)])

const triggers = (flow: DataFlowDefinition, type: string) => {
  const t = flow.trigger.type
  if (type === 'record.created') return t === 'record.created' || t === 'record.created_or_updated'
  if (type === 'record.updated') return t === 'record.updated' || t === 'record.created_or_updated' || t === 'field.changed'
  return false
}

export class DataFlowExecutor {
  private readonly now: () => Date
  private readonly newId: () => string
  private readonly maxDepth: number

  constructor(private readonly d: ExecutorDeps) {
    this.now = d.now ?? (() => new Date())
    this.newId = d.newId ?? (() => `dfr_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`)
    this.maxDepth = d.maxCascadeDepth ?? MAX_CASCADE_DEPTH
  }

  /** flows triggered by this event: source object matches, trigger type matches and a watched field changed */
  private matching(event: ChangeEvent, compiled: CompiledFlow[], all: boolean): CompiledFlow[] {
    return compiled.filter((c) => {
      if (c.flow.source.objectId !== event.objectId || !triggers(c.flow, event.type)) return false
      if (all || event.type === 'record.created') return true
      return event.changedFields.includes('*') || event.changedFields.some((f) => c.watched.includes(f))
    })
  }

  async handle(event: ChangeEvent, o: HandleOptions = {}): Promise<HandleResult> {
    if (event.schemaVersion !== undefined && !(SUPPORTED_EVENT_VERSIONS as readonly number[]).includes(event.schemaVersion)) {
      return { runs: [], emitted: [], rejected: `unsupported_event_version:${event.schemaVersion}` }
    }
    if (event.type !== 'record.created' && event.type !== 'record.updated') return { runs: [], emitted: [] }
    const flows = (o.flows ?? (await this.d.store.activeFlows(event.workspaceId))).filter((f) => f.workspaceId === event.workspaceId && (o.flows || f.enabled))
    if (!flows.length) return { runs: [], emitted: [] }
    const catalog = await this.d.catalog(event.workspaceId)
    const cascade = decodeCascade(event.correlation, event.eventId)
    const runs: DataFlowRun[] = []
    const emitted: ChangeEvent[] = []
    const invalid: DataFlowRun[] = []
    const compiled: CompiledFlow[] = []
    for (const f of flows) {
      const v = validateFlow(f, catalog)
      if (v.compiled) compiled.push(v.compiled)
      else if (f.source.objectId === event.objectId && triggers(f, event.type)) invalid.push(this.run(f, event, cascade, o, { status: 'dead_letter', reason: 'invalid_flow', error: v.errors.join('; ').slice(0, 1000) }))
    }
    for (const r of invalid) { runs.push(r); if (!o.dryRun) await this.d.store.logRun(r) }
    for (const c of this.matching(event, compiled, !!o.retry)) {
      // per-flow isolation: whatever happens here is recorded on this flow's run and never reaches the others
      const r: { run: DataFlowRun; emitted?: ChangeEvent[] } = await this.runFlow(c, event, cascade, catalog, o)
        .catch((e) => ({ run: this.run(c.flow, event, cascade, o, { status: 'dead_letter', reason: 'internal_error', error: String((e as Error)?.message ?? e).slice(0, 500) }) }))
      runs.push(r.run)
      if (r.emitted) emitted.push(...r.emitted)
      if (!o.dryRun) await this.d.store.logRun(r.run).catch(() => undefined)
    }
    return { runs, emitted }
  }

  private run(flow: DataFlowDefinition, event: ChangeEvent, cascade: Cascade, o: HandleOptions, x: { status: RunStatus; reason?: string; error?: string; changes?: PlannedChange[]; attempts?: number; nextAttemptAt?: string | null; startedAt?: string }): DataFlowRun {
    const now = this.now().toISOString()
    return {
      id: this.newId(), workspaceId: event.workspaceId, flowId: flow.id, flowVersion: flow.version, eventId: event.eventId,
      idempotencyKey: idempotencyKey(flow, event), sourceRecordId: event.recordId, sourceVersion: event.version,
      status: x.status, ...(x.reason ? { reason: x.reason } : {}), ...(x.error ? { error: x.error } : {}),
      depth: cascade.depth, attempts: x.attempts ?? (o.retry ? o.retry.attempts + 1 : 1), nextAttemptAt: x.nextAttemptAt ?? null,
      dryRun: !!o.dryRun, retryOf: o.retry?.runId ?? null, changes: x.changes ?? [], startedAt: x.startedAt ?? now, finishedAt: now,
    }
  }

  private async read(port: RecordPort, ws: string, id: string, o: HandleOptions): Promise<RecordSnapshot | null> {
    return o.overlay?.get(id) ?? (await port.get(ws, id))
  }

  private async runFlow(c: CompiledFlow, event: ChangeEvent, cascade: Cascade, catalog: SchemaCatalog, o: HandleOptions): Promise<{ run: DataFlowRun; emitted?: ChangeEvent[] }> {
    const flow = c.flow
    const startedAt = this.now().toISOString()
    const done = (x: Parameters<DataFlowExecutor['run']>[4]) => ({ run: this.run(flow, event, cascade, o, { startedAt, ...x }) })
    const limit = Math.min(flow.maxDepth ?? this.maxDepth, this.maxDepth)
    if (cascade.depth >= limit) return done({ status: 'skipped', reason: 'max_cascade_depth' })
    if (cascade.chain.includes(flowHash(flow.id))) return done({ status: 'skipped', reason: 'loop_prevented' })

    if (!o.dryRun && !o.retry) {
      const claim = await this.d.store.claim({ workspaceId: event.workspaceId, flowId: flow.id, flowVersion: flow.version, idempotencyKey: idempotencyKey(flow, event), sourceRecordId: event.recordId, sourceVersion: event.version, eventId: event.eventId })
      if (claim === 'duplicate') return done({ status: 'skipped', reason: 'duplicate' })
      if (claim === 'stale') return done({ status: 'skipped', reason: 'out_of_order' })
    }

    const changes: PlannedChange[] = []
    const emitted: ChangeEvent[] = []
    try {
      const port = this.d.recordsFor ? await this.d.recordsFor(flow) : this.d.records
      // always compute from the record as it is NOW: a late or replayed event can never write old values
      const source = await this.read(port, event.workspaceId, event.recordId, o)
      if (!source || source.deletedAt) return done({ status: 'skipped', reason: 'source_missing' })
      if (source.version < event.version && !o.overlay?.has(source.id)) return done({ status: 'skipped', reason: 'source_behind_event' })
      const links = await this.prefetchLinks(port, event.workspaceId, c, source, o)
      const env = (target?: RecordSnapshot, rollups?: Map<string, unknown[]>) => ({
        now: this.now(),
        source: (path: string[]) => (path.length === 1 ? source.data[path[0]] : linkValue(links, path, catalog, flow.source.objectId)),
        target: (fieldId: string) => target?.data[fieldId],
        rollup: (r: RollupRef) => {
          const rows = rollups?.get(rollupKey(r))
          if (!rows) throw new FlowFailure('rollup_without_target', 'ROLLUP needs a target record', false)
          return rows
        },
      })
      // records this source was linked to before the change and no longer is (re-linking): they must be recomputed too
      const removed = await this.removedTargets(port, event, c, source, catalog, o)
      const rollupFlow = c.refs.rollups.length > 0
      let conditionsPass = true
      for (const cond of c.conditions) {
        if (evaluate(cond, env()) !== true) { conditionsPass = false; break }
      }
      if (!conditionsPass && !(rollupFlow && removed.length)) return done({ status: 'skipped', reason: 'condition_false' })

      let targets = conditionsPass ? await this.resolveTargets(port, event.workspaceId, flow, source, catalog, o) : []
      if (!targets.length && !removed.length) {
        if (flow.onMissingTarget === 'fail') throw new FlowFailure('missing_target', 'No target record was found along the relationship path', false)
        return done({ status: 'skipped', reason: 'no_target' })
      }
      if (targets.length > 1) {
        if (flow.onMultipleTargets === 'fail') throw new FlowFailure('multiple_targets', `${targets.length} target records were found; this flow expects exactly one`, false)
        if (flow.onMultipleTargets === 'first') targets = [targets.sort((a, b) => a.id.localeCompare(b.id))[0]]
      }
      if (targets.length > (this.d.maxTargets ?? MAX_TARGETS)) throw new FlowFailure('too_many_targets', `${targets.length} targets exceed the limit of ${this.d.maxTargets ?? MAX_TARGETS}`, false)
      const keep = new Set(targets.map((t) => t.id))
      // a previous target is recomputed (rollups) or, for a plain copy, cleared when it still holds this source's value
      const work = [...targets.map((t) => ({ t, detach: false })), ...removed.filter((t) => !keep.has(t.id)).map((t) => ({ t, detach: !rollupFlow }))]

      const tf = c.targetField
      let skippedReason: string | undefined
      for (const item of work) {
        let target = item.t
        for (let attempt = 0; ; attempt++) {
          if (item.detach && flow.path[0]?.direction === 'forward') {
            const others = (await port.linked(event.workspaceId, source.objectId, flow.path[0].fieldId, target.id, false)).filter((x) => x.id !== source.id && !x.deletedAt)
            if (others.length) { skippedReason = 'other_sources_linked'; break }
          }
          const rollups = await this.prefetchRollups(port, event.workspaceId, c, target, catalog, o)
          let value: unknown
          if (flow.value.kind === 'copy') value = source.data[flow.source.fieldId]
          else if (flow.value.kind === 'constant') value = flow.value.value
          else if (flow.value.kind === 'expression') value = evaluate(c.value!, env(target, rollups))
          else {
            const m = mapValue(flow, c, source.data[flow.source.fieldId])
            if (m === UNMAPPED) { skippedReason = 'unmapped_value'; break }
            value = m
          }
          if (item.detach) {
            // the value this source gave the old target is now outdated; only remove it if it is still exactly that value
            if (isBlank(value) || !sameValue(target.data[tf.id], coerceToField(value, tf, flow.value.kind === 'copy' ? c.sourceField : undefined))) { skippedReason = 'detached_value_changed'; break }
            value = null
          }
          if (isBlank(value) && !item.detach) {
            if (flow.nullHandling.mode === 'skip') { skippedReason = 'null_value'; break }
            value = flow.nullHandling.mode === 'default' ? flow.nullHandling.default : null
          }
          const next = coerceToField(value, tf, flow.value.kind === 'copy' ? c.sourceField : undefined)
          const before = target.data[tf.id]
          if (sameValue(before, next)) break // no-op: nothing is written, nothing cascades
          if (flow.conflictPolicy === 'keep_existing' && !isBlank(before) && !item.detach) { skippedReason = 'kept_existing'; break }
          if (this.d.authorize && !(await this.d.authorize(flow, target))) throw new FlowFailure('not_authorized', 'The member who activated this flow may no longer change that record', false)

          const next1: Cascade = { depth: cascade.depth + 1, root: cascade.root, chain: [...cascade.chain, flowHash(flow.id)] }
          const correlation = encodeCascade(next1)
          if (o.dryRun) {
            const sim = { ...target, version: target.version + 1, data: { ...target.data, [tf.id]: next } }
            o.overlay?.set(sim.id, sim)
            changes.push({ objectId: target.objectId, recordId: target.id, fieldId: tf.id, before: before ?? null, after: next })
            emitted.push({ eventId: `${event.eventId}>${flow.id}>${target.id}`, workspaceId: event.workspaceId, type: 'record.updated', objectId: target.objectId, recordId: target.id, version: sim.version, changedFields: [tf.id], correlation })
            break
          }
          let written: RecordSnapshot
          try {
            written = await port.write(event.workspaceId, target, { [tf.id]: next }, correlation)
          } catch (e) {
            // someone changed the target between our read and our write: read it again and recompute once
            if ((e as { status?: number }).status === 409 && attempt === 0) {
              const fresh = await port.get(event.workspaceId, target.id)
              if (!fresh) throw new FlowFailure('target_missing', 'The target record disappeared during the write', false)
              target = fresh
              continue
            }
            throw e
          }
          const back = await port.get(event.workspaceId, target.id)
          if (!back || !sameValue(back.data[tf.id], next)) throw new FlowFailure('verify_failed', `Reading ${target.id} back did not show the new ${tf.label}`, true)
          changes.push({ objectId: target.objectId, recordId: target.id, fieldId: tf.id, before: before ?? null, after: next })
          emitted.push({ eventId: `${event.eventId}>${flow.id}>${target.id}`, workspaceId: event.workspaceId, type: 'record.updated', objectId: target.objectId, recordId: target.id, version: written.version, changedFields: [tf.id], correlation })
          break
        }
      }
      if (changes.length) return { run: this.run(flow, event, cascade, o, { startedAt, status: o.dryRun ? 'dry_run' : 'applied', changes }), emitted }
      return skippedReason && work.length === 1 ? done({ status: 'skipped', reason: skippedReason }) : done({ status: 'noop', ...(skippedReason ? { reason: skippedReason } : {}) })
    } catch (e) {
      const f = classify(e)
      const attempts = o.retry ? o.retry.attempts + 1 : 1
      const max = flow.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
      const retry = f.retryable && attempts < max && !o.dryRun
      return {
        run: this.run(flow, event, cascade, o, {
          startedAt, changes, attempts, status: retry ? 'retry' : 'dead_letter', reason: f.code, error: f.message.slice(0, 1000),
          nextAttemptAt: retry ? new Date(this.now().getTime() + backoffSeconds(attempts) * 1000).toISOString() : null,
        }),
        emitted,
      }
    }
  }

  /**
   * Re-linking: the targets this source pointed at BEFORE the event (from the event's previous values of the link fields the
   * flow depends on), minus the ones it points at now. Empty when the event carries no previous values or no link changed.
   */
  private async removedTargets(port: RecordPort, event: ChangeEvent, c: CompiledFlow, source: RecordSnapshot, catalog: SchemaCatalog, o: HandleOptions): Promise<RecordSnapshot[]> {
    const prev = event.previous
    const flow = c.flow
    if (!prev || !flow.path.length || event.type !== 'record.updated') return []
    const links = new Set<string>([...(flow.path[0].direction === 'forward' ? [flow.path[0].fieldId] : []), ...c.refs.rollups.filter((r) => r.objectId === flow.source.objectId).map((r) => r.linkFieldId)])
    const moved = [...links].filter((f) => f in prev && !sameValue(prev[f], source.data[f]))
    if (!moved.length) return []
    const before: RecordSnapshot = { ...source, data: { ...source.data, ...Object.fromEntries(moved.map((f) => [f, prev[f]])) } }
    const was = await this.resolveTargets(port, event.workspaceId, flow, before, catalog, o)
    const now = new Set((await this.resolveTargets(port, event.workspaceId, flow, source, catalog, o)).map((t) => t.id))
    return was.filter((t) => !now.has(t.id))
  }

  private async resolveTargets(port: RecordPort, ws: string, flow: DataFlowDefinition, source: RecordSnapshot, catalog: SchemaCatalog, o: HandleOptions): Promise<RecordSnapshot[]> {
    if (!flow.path.length) return [source]
    let cur: RecordSnapshot[] = [source]
    let obj = flow.source.objectId
    for (const s of flow.path) {
      const next = new Map<string, RecordSnapshot>()
      if (s.direction === 'forward') {
        for (const id of [...new Set(cur.flatMap((r) => toIds(r.data[s.fieldId])))]) {
          const r = await this.read(port, ws, id, o)
          if (r && !r.deletedAt && r.objectId === s.objectId) next.set(r.id, r)
        }
      } else {
        const link = catalog.field({ objectId: s.objectId, fieldId: s.fieldId })
        for (const r of cur) for (const x of await port.linked(ws, s.objectId, s.fieldId, r.id, isToMany(link?.relation?.cardinality))) if (!x.deletedAt) next.set(x.id, o.overlay?.get(x.id) ?? x)
      }
      cur = [...next.values()]
      obj = s.objectId
      if (!cur.length) break
    }
    return obj === flow.target.objectId ? cur : []
  }

  private async prefetchLinks(port: RecordPort, ws: string, c: CompiledFlow, source: RecordSnapshot, o: HandleOptions): Promise<Map<string, RecordSnapshot[]>> {
    const out = new Map<string, RecordSnapshot[]>()
    for (const link of new Set(c.refs.sourceLinks.map(([l]) => l))) {
      const recs: RecordSnapshot[] = []
      for (const id of toIds(source.data[link])) {
        const r = await this.read(port, ws, id, o)
        if (r && !r.deletedAt) recs.push(r)
      }
      out.set(link, recs)
    }
    return out
  }

  private async prefetchRollups(port: RecordPort, ws: string, c: CompiledFlow, target: RecordSnapshot, catalog: SchemaCatalog, o: HandleOptions): Promise<Map<string, unknown[]>> {
    const out = new Map<string, unknown[]>()
    for (const r of c.refs.rollups) {
      const link = catalog.field({ objectId: r.objectId, fieldId: r.linkFieldId })
      const rows = (await port.linked(ws, r.objectId, r.linkFieldId, target.id, isToMany(link?.relation?.cardinality)))
        .map((x) => o.overlay?.get(x.id) ?? x)
        .filter((x) => !x.deletedAt && (!r.filter || sameValue(x.data[r.filter.fieldId], r.filter.value)))
      out.set(rollupKey(r), rows.map((x) => x.data[r.fieldId]))
    }
    return out
  }

  /**
   * Runs an event and, inline, every change it causes (breadth first) up to the cascade limit. Used by dry-run previews and
   * tests; in production each cascaded write reaches the engine again through the outbox with the same correlation chain.
   */
  async runCascade(event: ChangeEvent, o: HandleOptions = {}): Promise<{ runs: DataFlowRun[]; events: number; rejected?: string }> {
    const opts = o.dryRun ? { ...o, overlay: o.overlay ?? new Map<string, RecordSnapshot>() } : o
    const queue = [event]
    const runs: DataFlowRun[] = []
    let events = 0
    while (queue.length && events < 1000) {
      const e = queue.shift()!
      events++
      const r = await this.handle(e, opts)
      if (r.rejected) return { runs, events, rejected: r.rejected }
      runs.push(...r.runs)
      queue.push(...r.emitted)
    }
    return { runs, events }
  }

  /** re-runs due failed runs (retry with backoff; after maxAttempts the run is dead-lettered) */
  async retryDue(limit = 25): Promise<DataFlowRun[]> {
    const due = (await this.d.store.dueRetries?.(limit)) ?? []
    const out: DataFlowRun[] = []
    for (const r of due) {
      const flows = await this.d.store.activeFlows(r.workspaceId)
      const flow = flows.find((f) => f.id === r.flowId)
      const event: ChangeEvent = { eventId: r.eventId, workspaceId: r.workspaceId, type: 'record.updated', objectId: flow?.source.objectId ?? '', recordId: r.sourceRecordId, version: r.sourceVersion, changedFields: ['*'] }
      if (!flow || !flow.enabled || flow.version !== r.flowVersion) {
        const gone = this.run(flow ?? ({ id: r.flowId, version: r.flowVersion } as DataFlowDefinition), event, { depth: r.depth, root: 'retry', chain: [] }, { retry: { runId: r.id, attempts: r.attempts } }, { status: 'skipped', reason: !flow || !flow.enabled ? 'flow_disabled' : 'flow_changed', attempts: r.attempts })
        await this.d.store.logRun(gone)
        out.push(gone)
        continue
      }
      const res = await this.handle({ ...event, correlation: r.depth ? encodeCascade({ depth: r.depth, root: 'retry', chain: [] }) : null }, { flows: [flow], retry: { runId: r.id, attempts: r.attempts } })
      out.push(...res.runs)
    }
    return out
  }
}

export const idempotencyKey = (flow: Pick<DataFlowDefinition, 'id' | 'version'>, event: Pick<ChangeEvent, 'recordId' | 'version'>) => `${flow.id}@${flow.version}:${event.recordId}@${event.version}`

const UNMAPPED = Symbol('unmapped')
function mapValue(flow: DataFlowDefinition, c: CompiledFlow, raw: unknown): unknown {
  if (flow.value.kind !== 'map') return raw
  const v = flow.value
  const opts = c.sourceField.options ?? []
  const one = (x: unknown): unknown => {
    if (isBlank(x)) return null
    const label = opts.find((o) => o.id === String(x))?.label
    const hit = v.map.find((m) => String(m.from) === String(x) || (label !== undefined && String(m.from).toLowerCase() === label.toLowerCase()))
    if (hit) return hit.to
    return v.default ? v.default.to : UNMAPPED
  }
  if (Array.isArray(raw)) {
    const out = raw.map(one).filter((x) => x !== UNMAPPED)
    return out.length || !raw.length ? out.flat() : UNMAPPED
  }
  return one(raw)
}

function linkValue(links: Map<string, RecordSnapshot[]>, path: string[], catalog: SchemaCatalog, objectId: string): unknown {
  const recs = links.get(path[0]) ?? []
  const link = catalog.field({ objectId, fieldId: path[0] })
  const vals = recs.map((r) => r.data[path[1]])
  return isToMany(link?.relation?.cardinality) ? vals.flatMap((v) => (Array.isArray(v) ? v : isBlank(v) ? [] : [v])) : (vals[0] ?? null)
}
