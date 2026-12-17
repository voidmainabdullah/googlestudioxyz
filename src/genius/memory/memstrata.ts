/**
 * MemStrata: the bi-temporal ledger of what Genius knows about a workspace.
 *
 * Every fact has two time axes: VALID time (when it is true for the project) and TRANSACTION time (when the ledger believed it).
 * Nothing is edited or deleted: a change closes the old row's transaction time and appends new rows, so the answers to "what is
 * true now", "what was true on 3 March" and "what did we believe on 3 March" all stay available, with their provenance.
 *
 * `LedgerPort` is the one interface the rest of Genius uses. `InMemoryLedger` (here) and the Postgres adapter
 * (src/server/genius/ledger.ts, migration 0850) implement the same semantics; tests/memstrata.test.ts runs one contract against both.
 */
export type FactKind = 'fact' | 'requirement' | 'decision' | 'preference' | 'schema' | 'integration'
export type FactSource = 'user' | 'genius' | 'system' | 'import'

export interface Fact {
  id: string
  workspaceId: string
  /** what the fact is about, e.g. "module:deals" or "workspace" */
  subject: string
  /** which aspect, e.g. "schema", "requirement:currency" */
  predicate: string
  kind: FactKind
  value: unknown
  validFrom: string
  validTo: string | null
  recordedFrom: string
  recordedTo: string | null
  supersedes: string | null
  source: FactSource
  sourceRef: string | null
  actor: string | null
  confidence: number
}

export interface AssertInput {
  subject: string
  predicate: string
  value: unknown
  kind?: FactKind
  /** when it becomes true (defaults to now) */
  validFrom?: string
  source?: FactSource
  /** where it came from: a run id, a message id */
  sourceRef?: string
  actor?: string
  confidence?: number
}
export interface QueryInput { subject?: string; predicate?: string; kind?: FactKind; validAt?: string; knownAt?: string; limit?: number }

export interface LedgerPort {
  assert(workspaceId: string, f: AssertInput): Promise<Fact>
  retract(workspaceId: string, k: { subject: string; predicate: string; validFrom?: string; source?: FactSource; sourceRef?: string; actor?: string }): Promise<{ retracted: number }>
  query(workspaceId: string, q?: QueryInput): Promise<Fact[]>
  history(workspaceId: string, subject: string, predicate?: string): Promise<Fact[]>
}

const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b))
const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([x], [y]) => x.localeCompare(y)).map(([k, x]) => [k, canon(x)])) : v)

/** reference implementation of the ledger semantics, in memory (tests, local use). `now` is injectable and must advance on each call. */
export class InMemoryLedger implements LedgerPort {
  private rows: Fact[] = []
  private n = 0
  private last = 0
  constructor(private clock: () => number = () => Date.now()) {}
  /** strictly increasing, so two writes in the same millisecond still have an order */
  private tick = () => (this.last = Math.max(this.clock(), this.last + 1))
  private iso = (ms: number) => new Date(ms).toISOString()

  async assert(ws: string, f: AssertInput): Promise<Fact> {
    const now = this.tick()
    const vf = f.validFrom ? Date.parse(f.validFrom) : now
    if (!Number.isFinite(vf)) throw new Error('validFrom is not a date')
    const key = (r: Fact) => r.workspaceId === ws && r.subject === f.subject && r.predicate === f.predicate && r.recordedTo === null
    const cur = this.rows.filter(key).filter((r) => Date.parse(r.validFrom) <= vf && (r.validTo === null || Date.parse(r.validTo) > vf)).sort((a, b) => Date.parse(b.validFrom) - Date.parse(a.validFrom))[0]
    if (cur && cur.validTo === null && same(cur.value, f.value)) return cur
    for (const old of this.rows.filter(key).filter((r) => r.validTo === null || Date.parse(r.validTo) > vf)) {
      old.recordedTo = this.iso(now)
      if (Date.parse(old.validFrom) < vf) this.rows.push({ ...old, id: `f${++this.n}`, validTo: this.iso(vf), recordedFrom: this.iso(now), recordedTo: null, supersedes: old.id })
    }
    const nf: Fact = {
      id: `f${++this.n}`, workspaceId: ws, subject: f.subject, predicate: f.predicate, kind: f.kind ?? 'fact', value: f.value,
      validFrom: this.iso(vf), validTo: null, recordedFrom: this.iso(now), recordedTo: null, supersedes: cur?.id ?? null,
      source: f.source ?? 'genius', sourceRef: f.sourceRef ?? null, actor: f.actor ?? null, confidence: f.confidence ?? 1,
    }
    this.rows.push(nf)
    return nf
  }

  async retract(ws: string, k: { subject: string; predicate: string; validFrom?: string; source?: FactSource; sourceRef?: string; actor?: string }) {
    const now = this.tick()
    const vf = k.validFrom ? Date.parse(k.validFrom) : now
    let n = 0
    for (const old of this.rows.filter((r) => r.workspaceId === ws && r.subject === k.subject && r.predicate === k.predicate && r.recordedTo === null && (r.validTo === null || Date.parse(r.validTo) > vf))) {
      old.recordedTo = this.iso(now)
      n++
      if (Date.parse(old.validFrom) < vf) this.rows.push({ ...old, id: `f${++this.n}`, validTo: this.iso(vf), recordedFrom: this.iso(now), recordedTo: null, supersedes: old.id, source: k.source ?? 'genius', sourceRef: k.sourceRef ?? old.sourceRef, actor: k.actor ?? old.actor })
    }
    return { retracted: n }
  }

  async query(ws: string, q: QueryInput = {}): Promise<Fact[]> {
    const at = q.validAt ? Date.parse(q.validAt) : Math.max(this.clock(), this.last) + 1
    const known = q.knownAt ? Date.parse(q.knownAt) : null
    return this.rows
      .filter((r) => r.workspaceId === ws && (!q.subject || r.subject === q.subject) && (!q.predicate || r.predicate === q.predicate) && (!q.kind || r.kind === q.kind))
      .filter((r) => Date.parse(r.validFrom) <= at && (r.validTo === null || Date.parse(r.validTo) > at))
      .filter((r) => (known === null ? r.recordedTo === null : Date.parse(r.recordedFrom) <= known && (r.recordedTo === null || Date.parse(r.recordedTo) > known)))
      .sort((a, b) => a.subject.localeCompare(b.subject) || a.predicate.localeCompare(b.predicate))
      .slice(0, Math.min(Math.max(q.limit ?? 200, 1), 1000))
      .map((r) => ({ ...r }))
  }

  async history(ws: string, subject: string, predicate?: string): Promise<Fact[]> {
    return this.rows.filter((r) => r.workspaceId === ws && r.subject === subject && (!predicate || r.predicate === predicate)).sort((a, b) => Date.parse(a.recordedFrom) - Date.parse(b.recordedFrom) || Date.parse(a.validFrom) - Date.parse(b.validFrom)).map((r) => ({ ...r }))
  }
}

/** The current value of one fact, or undefined when it is not true now. */
export async function currentValue<T = unknown>(l: LedgerPort, ws: string, subject: string, predicate: string): Promise<T | undefined> {
  return (await l.query(ws, { subject, predicate, limit: 1 }))[0]?.value as T | undefined
}

/** A fact as a single short line for a prompt: what, since when, and where it came from. */
export const factLine = (f: Fact): string => {
  const v = typeof f.value === 'string' ? f.value : JSON.stringify(f.value)
  return `${f.subject} · ${f.predicate}: ${v.length > 240 ? `${v.slice(0, 237)}...` : v} (since ${f.validFrom.slice(0, 10)}, by ${f.source}${f.sourceRef ? ` ${f.sourceRef}` : ''})`
}

/** The facts that matter for a request: the current truth about the subjects it mentions, newest and most certain first. */
export async function currentTruthFor(l: LedgerPort, ws: string, subjects: string[], opts: { kinds?: FactKind[]; limit?: number } = {}): Promise<Fact[]> {
  const all: Fact[] = []
  for (const s of [...new Set(subjects)].slice(0, 40)) all.push(...(await l.query(ws, { subject: s, limit: 50 })))
  return all
    .filter((f) => !opts.kinds || opts.kinds.includes(f.kind))
    .sort((a, b) => b.confidence - a.confidence || Date.parse(b.validFrom) - Date.parse(a.validFrom))
    .slice(0, opts.limit ?? 30)
}
