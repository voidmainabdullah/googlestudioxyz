import { toPgVector } from './embeddings'
import { redactSecrets } from './redact'

/**
 * Durable AI memory in Supabase (tables from supabase/migrations/0300_ai_memory.sql), spoken to over PostgREST with the
 * service-role key. The tenant is bound ONCE, from the verified session (`principalFromVerifiedUser`), and every request adds
 * it itself: table reads/updates/deletes carry `tenant_id=eq.<id>&user_id=eq.<id>`, inserts have tenant_id/user_id overwritten,
 * RPCs get `p_tenant`/`p_user`. No method accepts a tenant id as an argument.
 *
 * Degrades gracefully: with no service key, a non-uuid tenant, or tables that are not migrated yet, every method returns its
 * empty value (never throws) and `health()` says why. A "relation does not exist" answer switches the feature off for this
 * isolate for a few minutes, so an unmigrated project costs one failed request, not one per call.
 */
export interface RepoConfig {
  url: string
  serviceKey: string
  fetch?: typeof fetch
  timeoutMs?: number
}

export interface Principal {
  readonly tenantId: string
  readonly userId: string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The only way to build a principal: from a user id that the server verified against Supabase auth. */
export const principalFromVerifiedUser = (verified: { userId: string }): Principal => Object.freeze({ tenantId: verified.userId, userId: verified.userId })

export type FactSource = 'conversation' | 'user_edit' | 'studio' | 'import' | 'system'
export type MemoryTable = 'ai_conversations' | 'ai_summaries' | 'ai_facts' | 'ai_knowledge' | 'ai_qa_cache' | 'ai_audit_log'

export interface FactRow {
  id: string
  kind: string
  key: string
  text: string
  version: number
  source: FactSource
  confidence: number
  updated_at: string
}
export interface SummaryRow {
  id: string
  summary: string
  conversation_ref: string | null
  updated_at: string
}
export interface SearchHit {
  id: string
  source: 'fact' | 'summary' | 'knowledge' | 'conversation'
  content: string
  created_at: string
  dense_rank: number | null
  text_rank: number | null
  score: number
}
export interface CacheHit {
  id: string
  question: string
  answer: string
  similarity: number
}
export interface AuditEntry {
  surface: 'geni' | 'studio' | 'prefetch' | 'memory'
  route?: string
  query?: string
  retrievedIds?: string[]
  model?: string
  latencyMs?: number
  ttftMs?: number
  stageMs?: Record<string, number>
  tokensIn?: number
  tokensOut?: number
  cacheHit?: boolean
  outcome: 'ok' | 'error' | 'cached' | 'direct' | 'blocked' | 'rate_limited'
  flags?: string[]
  provenance?: Record<string, unknown>
}

export interface RepoHealth {
  configured: boolean
  /** null = not checked yet in this isolate */
  migrated: boolean | null
  enabled: boolean
  reason?: string
  checkedAt?: string
}

const DOWN_FOR_MS = 5 * 60_000
/** per Supabase project, per isolate: whether the AI tables answered */
const migratedState = new Map<string, { migrated: boolean; at: number; reason?: string }>()
export const resetMemoryHealth = () => migratedState.clear()

const isMissingSchema = (status: number, body: string) =>
  status === 404 || /PGRST20[25]|42P01|42883|does not exist|Could not find the (table|function)/i.test(body)

export class MemoryRepo {
  private readonly base: string
  constructor(
    private readonly cfg: RepoConfig,
    readonly principal: Principal,
  ) {
    this.base = cfg.url.replace(/\/+$/, '')
  }

  get configured(): boolean {
    return !!this.cfg.url && !!this.cfg.serviceKey && UUID.test(this.principal.tenantId) && UUID.test(this.principal.userId)
  }

  /** usable right now: configured, and not known to be unmigrated */
  get enabled(): boolean {
    if (!this.configured) return false
    const s = migratedState.get(this.base)
    return !(s && !s.migrated && Date.now() - s.at < DOWN_FOR_MS)
  }

  /** Feature flag + reason. `probe` does one cheap read when this isolate has not checked yet. */
  async health(probe = false): Promise<RepoHealth> {
    if (!this.cfg.url || !this.cfg.serviceKey) return { configured: false, migrated: null, enabled: false, reason: 'SUPABASE_SERVICE_ROLE_KEY or SUPABASE_URL missing' }
    if (!this.configured) return { configured: false, migrated: null, enabled: false, reason: 'tenant id is not a Supabase user id' }
    if (probe && !migratedState.has(this.base)) await this.table('GET', 'ai_facts', { select: 'id', limit: '1' })
    const s = migratedState.get(this.base)
    return { configured: true, migrated: s ? s.migrated : null, enabled: this.enabled, reason: s?.reason, checkedAt: s ? new Date(s.at).toISOString() : undefined }
  }

  // ---- transport ----------------------------------------------------------------------------------------------------------

  private async send(method: string, path: string, body?: unknown, prefer?: string): Promise<{ ok: boolean; data: unknown }> {
    if (!this.enabled) return { ok: false, data: null }
    const f = this.cfg.fetch ?? fetch
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), this.cfg.timeoutMs ?? 2500)
    try {
      const res = await f(`${this.base}/rest/v1/${path}`, {
        method,
        headers: { apikey: this.cfg.serviceKey, authorization: `Bearer ${this.cfg.serviceKey}`, 'content-type': 'application/json', accept: 'application/json', ...(prefer ? { prefer } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctl.signal,
      })
      const text = await res.text().catch(() => '')
      if (!res.ok) {
        if (isMissingSchema(res.status, text)) migratedState.set(this.base, { migrated: false, at: Date.now(), reason: 'AI memory tables are not migrated (run supabase/migrations/0300_ai_memory.sql)' })
        else console.warn('[ai-memory]', method, path.split('?')[0], res.status)
        return { ok: false, data: null }
      }
      migratedState.set(this.base, { migrated: true, at: Date.now() })
      let data: unknown = null
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        data = null
      }
      return { ok: true, data }
    } catch {
      return { ok: false, data: null }
    } finally {
      clearTimeout(timer)
    }
  }

  /** every table call: the tenant and user filters are added here, after (and over) anything the caller passed */
  private table(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', table: MemoryTable, query: Record<string, string> = {}, body?: Record<string, unknown> | Record<string, unknown>[], prefer?: string) {
    const q = new URLSearchParams(query)
    q.set('tenant_id', `eq.${this.principal.tenantId}`)
    q.set('user_id', `eq.${this.principal.userId}`)
    // inserts are filtered by their body, not the query string (PostgREST ignores filters on POST)
    if (method === 'POST') {
      q.delete('tenant_id')
      q.delete('user_id')
    }
    const scoped = body === undefined ? undefined : Array.isArray(body) ? body.map((b) => this.scope(b)) : method === 'POST' ? this.scope(body) : this.strip(body)
    return this.send(method, `${table}?${q.toString()}`, scoped, prefer)
  }

  private scope(b: Record<string, unknown>) {
    return { ...b, tenant_id: this.principal.tenantId, user_id: this.principal.userId }
  }
  /** an update may never move a row to another tenant */
  private strip(b: Record<string, unknown>) {
    const { tenant_id: _t, user_id: _u, ...rest } = b
    return rest
  }

  private rpc(fn: string, args: Record<string, unknown>) {
    return this.send('POST', `rpc/${fn}`, { ...args, p_tenant: this.principal.tenantId, p_user: this.principal.userId })
  }

  // ---- writes -------------------------------------------------------------------------------------------------------------

  async appendTurn(role: 'user' | 'assistant', content: string, o: { conversationRef?: string; provenance?: Record<string, unknown> } = {}): Promise<string | null> {
    const r = redactSecrets(content.slice(0, 20000))
    if (!r.text) return null
    const res = await this.table('POST', 'ai_conversations', { select: 'id' }, { role, content: r.text, conversation_ref: o.conversationRef ?? null, provenance: { ...o.provenance, redacted: r.redacted } }, 'return=representation')
    return (res.data as { id: string }[] | null)?.[0]?.id ?? null
  }

  async upsertFact(f: { kind: string; key: string; text: string; source?: FactSource; confidence?: number; provenance?: Record<string, unknown> }): Promise<{ id: string; version: number; changed: boolean } | null> {
    const text = redactSecrets(f.text.slice(0, 400))
    const key = redactSecrets(f.key.slice(0, 80))
    if (!text.text || !key.text || text.text.includes('[redacted]') || key.text.includes('[redacted]')) return null
    const kind = /^[a-z_]{2,24}$/.test(f.kind) ? f.kind : 'fact'
    const res = await this.rpc('ai_upsert_fact', { p_kind: kind, p_key: key.text, p_text: text.text, p_source: f.source ?? 'conversation', p_confidence: Math.min(1, Math.max(0, f.confidence ?? 0.6)), p_provenance: f.provenance ?? {} })
    const row = (res.data as { id: string; version: number; changed: boolean }[] | null)?.[0]
    return row ?? null
  }

  async upsertSummary(s: { conversationRef: string; summary: string; turnCount: number }): Promise<string | null> {
    const text = redactSecrets(s.summary.slice(0, 8000)).text
    if (!text) return null
    const existing = await this.table('GET', 'ai_summaries', { select: 'id', conversation_ref: `eq.${s.conversationRef}`, deleted_at: 'is.null', limit: '1' })
    const id = (existing.data as { id: string }[] | null)?.[0]?.id
    if (id) {
      const res = await this.table('PATCH', 'ai_summaries', { id: `eq.${id}` }, { summary: text, turn_count: s.turnCount, embedding: null })
      return res.ok ? id : null
    }
    const res = await this.table('POST', 'ai_summaries', { select: 'id' }, { conversation_ref: s.conversationRef, summary: text, turn_count: s.turnCount }, 'return=representation')
    return (res.data as { id: string }[] | null)?.[0]?.id ?? null
  }

  async upsertKnowledge(k: { ref: string; title?: string; body: string; source?: 'kb' | 'record' | 'note' | 'file' | 'studio' }): Promise<string | null> {
    const body = redactSecrets(k.body.slice(0, 8000)).text
    if (!body) return null
    const res = await this.table('POST', 'ai_knowledge', { select: 'id', on_conflict: 'tenant_id,user_id,ref' }, { ref: k.ref.slice(0, 200), title: redactSecrets((k.title ?? '').slice(0, 200)).text, body, source: k.source ?? 'kb', deleted_at: null, embedding: null }, 'return=representation,resolution=merge-duplicates')
    return (res.data as { id: string }[] | null)?.[0]?.id ?? null
  }

  async setEmbedding(table: Exclude<MemoryTable, 'ai_audit_log'>, id: string, vector: number[]): Promise<boolean> {
    if (!UUID.test(id)) return false
    return (await this.table('PATCH', table, { id: `eq.${id}` }, { embedding: toPgVector(vector) })).ok
  }

  async softDelete(table: 'ai_facts' | 'ai_knowledge' | 'ai_summaries' | 'ai_conversations', id: string): Promise<boolean> {
    if (!UUID.test(id)) return false
    return (await this.table('PATCH', table, { id: `eq.${id}` }, { deleted_at: new Date().toISOString() })).ok
  }

  /** soft-delete a knowledge snippet by its ref (a deleted CRM record) */
  async deleteKnowledgeRef(ref: string): Promise<boolean> {
    return (await this.table('PATCH', 'ai_knowledge', { ref: `eq.${ref.slice(0, 200)}` }, { deleted_at: new Date().toISOString() })).ok
  }

  async audit(e: AuditEntry): Promise<boolean> {
    const q = e.query ? redactSecrets(e.query.slice(0, 4000)).text : null
    const res = await this.table('POST', 'ai_audit_log', {}, {
      surface: e.surface,
      route: e.route ?? null,
      query: q,
      retrieved_ids: (e.retrievedIds ?? []).slice(0, 50),
      model: e.model ?? null,
      latency_ms: e.latencyMs === undefined ? null : Math.round(e.latencyMs),
      ttft_ms: e.ttftMs === undefined ? null : Math.round(e.ttftMs),
      stage_ms: e.stageMs ?? {},
      tokens_in: e.tokensIn ?? null,
      tokens_out: e.tokensOut ?? null,
      cache_hit: !!e.cacheHit,
      outcome: e.outcome,
      flags: (e.flags ?? []).slice(0, 20),
      provenance: e.provenance ?? {},
    }, 'return=minimal')
    return res.ok
  }

  // ---- reads --------------------------------------------------------------------------------------------------------------

  async listFacts(limit = 30): Promise<FactRow[]> {
    const res = await this.table('GET', 'ai_facts', { select: 'id,kind,key,text,version,source,confidence,updated_at', deleted_at: 'is.null', order: 'updated_at.desc', limit: String(Math.min(200, Math.max(1, limit))) })
    return (res.data as FactRow[] | null) ?? []
  }

  async recentSummaries(limit = 3): Promise<SummaryRow[]> {
    const res = await this.table('GET', 'ai_summaries', { select: 'id,summary,conversation_ref,updated_at', deleted_at: 'is.null', order: 'updated_at.desc', limit: String(Math.min(20, Math.max(1, limit))) })
    return (res.data as SummaryRow[] | null) ?? []
  }

  async recentTurns(conversationRef: string, limit = 20): Promise<{ role: string; content: string; created_at: string }[]> {
    const res = await this.table('GET', 'ai_conversations', { select: 'role,content,created_at', conversation_ref: `eq.${conversationRef}`, deleted_at: 'is.null', order: 'created_at.desc', limit: String(Math.min(100, Math.max(1, limit))) })
    return (res.data as { role: string; content: string; created_at: string }[] | null) ?? []
  }

  async hybridSearch(query: string, embedding: number[] | null, k = 30): Promise<SearchHit[]> {
    const res = await this.rpc('ai_hybrid_search', { p_query: query.slice(0, 2000), p_embedding: embedding ? toPgVector(embedding) : null, p_k: Math.min(100, Math.max(1, k)) })
    return (res.data as SearchHit[] | null) ?? []
  }

  async cacheExact(questionNorm: string): Promise<CacheHit | null> {
    const res = await this.table('GET', 'ai_qa_cache', { select: 'id,question,answer', question_norm: `eq.${questionNorm.slice(0, 4000)}`, deleted_at: 'is.null', expires_at: `gt.${new Date().toISOString()}`, limit: '1' })
    const row = (res.data as { id: string; question: string; answer: string }[] | null)?.[0]
    return row ? { ...row, similarity: 1 } : null
  }

  async cacheLookup(embedding: number[], minSimilarity = 0.92): Promise<CacheHit | null> {
    const res = await this.rpc('ai_cache_lookup', { p_embedding: toPgVector(embedding), p_min_similarity: minSimilarity })
    return (res.data as CacheHit[] | null)?.[0] ?? null
  }

  async cacheStore(c: { route: 'general_qa' | 'memory_recall'; question: string; questionNorm: string; embedding: number[] | null; answer: string; ttlSeconds: number }): Promise<boolean> {
    const q = redactSecrets(c.question.slice(0, 4000))
    const a = redactSecrets(c.answer.slice(0, 20000))
    // never cache anything that held a secret
    if (q.redacted || a.redacted || !a.text) return false
    const res = await this.table('POST', 'ai_qa_cache', { on_conflict: 'tenant_id,user_id,question_norm' }, {
      route: c.route,
      question: q.text,
      question_norm: c.questionNorm.slice(0, 4000),
      embedding: c.embedding ? toPgVector(c.embedding) : null,
      answer: a.text,
      expires_at: new Date(Date.now() + c.ttlSeconds * 1000).toISOString(),
      hit_count: 0,
      deleted_at: null,
    }, 'return=minimal,resolution=merge-duplicates')
    return res.ok
  }

  async cacheInvalidate(): Promise<boolean> {
    return (await this.table('DELETE', 'ai_qa_cache', {}, undefined, 'return=minimal')).ok
  }

  /** Right to forget: hard purge of every memory row and cache entry of this tenant/user. */
  async forget(): Promise<Record<string, number> | null> {
    const res = await this.rpc('ai_forget', {})
    return res.ok ? ((res.data as Record<string, number>) ?? {}) : null
  }

  async exportAll(): Promise<{ facts: FactRow[]; summaries: SummaryRow[]; knowledge: unknown[]; conversations: unknown[] }> {
    const [facts, summaries, knowledge, conversations] = await Promise.all([
      this.listFacts(200),
      this.recentSummaries(20),
      this.table('GET', 'ai_knowledge', { select: 'id,ref,title,body,source,updated_at', deleted_at: 'is.null', order: 'updated_at.desc', limit: '500' }),
      this.table('GET', 'ai_conversations', { select: 'id,conversation_ref,role,content,created_at', deleted_at: 'is.null', order: 'created_at.desc', limit: '500' }),
    ])
    return { facts, summaries, knowledge: (knowledge.data as unknown[] | null) ?? [], conversations: (conversations.data as unknown[] | null) ?? [] }
  }
}

/** Build the repo for a verified user, from the server config (no secret is ever read from the request). */
export function memoryRepoFor(cfg: { supabaseUrl: string; serviceRoleKey: string }, verified: { userId: string }, f?: typeof fetch): MemoryRepo {
  return new MemoryRepo({ url: cfg.supabaseUrl, serviceKey: cfg.serviceRoleKey, fetch: f }, principalFromVerifiedUser(verified))
}
