import { vi } from 'vitest'
import { cosine, normalizeVector } from '#/server/ai/embeddings'
import { tokenize } from '#/server/ai/text'

/**
 * In-memory stand-in for the PostgREST endpoints the AI memory repo uses (tables + the 0300 RPCs). Filters are applied the
 * way PostgREST applies them (`col=eq.x`, `is.null`, `gt.x`), and the RPCs filter by `p_tenant`/`p_user` exactly as the SQL
 * functions do, so tenant isolation can be tested end to end through the repo.
 */
type Row = Record<string, any>
export interface Call {
  method: string
  url: URL
  path: string
  body: any
}

let seq = 0
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`
const vec = (v: unknown): number[] | null => (typeof v === 'string' ? (JSON.parse(v) as number[]) : Array.isArray(v) ? (v as number[]) : null)

export function fakePostgrest(opts: { missing?: boolean; failStatus?: number } = {}) {
  const tables: Record<string, Row[]> = {}
  const calls: Call[] = []
  const rows = (t: string) => (tables[t] ??= [])

  const matches = (r: Row, q: URLSearchParams) => {
    for (const [k, v] of q) {
      if (['select', 'order', 'limit', 'on_conflict'].includes(k)) continue
      const [op, ...rest] = v.split('.')
      const val = rest.join('.')
      if (op === 'eq' && String(r[k]) !== val) return false
      if (op === 'is' && val === 'null' && r[k] != null) return false
      if (op === 'gt' && !(String(r[k]) > val)) return false
    }
    return true
  }

  const docs = (tenant: string, user: string) => [
    ...rows('ai_facts').filter((r) => r.tenant_id === tenant && r.user_id === user && !r.deleted_at).map((r) => ({ id: r.id, source: 'fact', content: r.text, created_at: r.updated_at, embedding: r.embedding })),
    ...rows('ai_summaries').filter((r) => r.tenant_id === tenant && r.user_id === user && !r.deleted_at).map((r) => ({ id: r.id, source: 'summary', content: r.summary, created_at: r.updated_at, embedding: r.embedding })),
    ...rows('ai_knowledge').filter((r) => r.tenant_id === tenant && r.user_id === user && !r.deleted_at).map((r) => ({ id: r.id, source: 'knowledge', content: r.title ? `${r.title}: ${r.body}` : r.body, created_at: r.updated_at, embedding: r.embedding })),
    ...rows('ai_conversations').filter((r) => r.tenant_id === tenant && r.user_id === user && !r.deleted_at).map((r) => ({ id: r.id, source: 'conversation', content: r.content, created_at: r.created_at, embedding: r.embedding })),
  ]

  const rpc: Record<string, (a: Row) => unknown> = {
    ai_upsert_fact: (a) => {
      const cur = rows('ai_facts').find((r) => r.tenant_id === a.p_tenant && r.user_id === a.p_user && r.kind === a.p_kind && r.key === a.p_key && !r.deleted_at)
      const now = new Date().toISOString()
      if (!cur) {
        const row = { id: uuid(), tenant_id: a.p_tenant, user_id: a.p_user, kind: a.p_kind, key: a.p_key, text: a.p_text, version: 1, source: a.p_source, confidence: a.p_confidence, provenance: a.p_provenance, created_at: now, updated_at: now, deleted_at: null, embedding: null }
        rows('ai_facts').push(row)
        return [{ id: row.id, version: 1, changed: true }]
      }
      if (cur.text !== a.p_text) {
        Object.assign(cur, { text: a.p_text, version: cur.version + 1, embedding: null, updated_at: now })
        return [{ id: cur.id, version: cur.version, changed: true }]
      }
      return [{ id: cur.id, version: cur.version, changed: false }]
    },
    ai_hybrid_search: (a) => {
      const all = docs(a.p_tenant, a.p_user)
      const q = new Set(tokenize(a.p_query ?? ''))
      const lex = all.map((d) => ({ d, s: tokenize(d.content).filter((w) => q.has(w)).length })).filter((x) => x.s > 0).sort((x, y) => y.s - x.s)
      const e = vec(a.p_embedding)
      const dense = e ? all.filter((d) => d.embedding).map((d) => ({ d, s: cosine(e, d.embedding) })).sort((x, y) => y.s - x.s).slice(0, a.p_k) : []
      const score = new Map<string, { d: any; s: number; dr: number | null; tr: number | null }>()
      dense.forEach((x, i) => score.set(x.d.id, { d: x.d, s: 1 / (61 + i), dr: i + 1, tr: null }))
      lex.forEach((x, i) => {
        const cur = score.get(x.d.id) ?? { d: x.d, s: 0, dr: null, tr: null }
        cur.s += 1 / (61 + i)
        cur.tr = i + 1
        score.set(x.d.id, cur)
      })
      return [...score.values()].sort((x, y) => y.s - x.s).slice(0, a.p_k).map((x) => ({ id: x.d.id, source: x.d.source, content: x.d.content, created_at: x.d.created_at, dense_rank: x.dr, text_rank: x.tr, score: x.s }))
    },
    ai_cache_lookup: (a) => {
      const e = vec(a.p_embedding)!
      const best = rows('ai_qa_cache').filter((r) => r.tenant_id === a.p_tenant && r.user_id === a.p_user && !r.deleted_at && r.embedding && r.expires_at > new Date().toISOString()).map((r) => ({ r, s: cosine(e, r.embedding) })).sort((x, y) => y.s - x.s)[0]
      if (!best || best.s < a.p_min_similarity) return []
      best.r.hit_count += 1
      return [{ id: best.r.id, question: best.r.question, answer: best.r.answer, similarity: best.s }]
    },
    ai_forget: (a) => {
      const out: Record<string, number> = {}
      for (const [t, name] of [['ai_conversations', 'conversations'], ['ai_summaries', 'summaries'], ['ai_facts', 'facts'], ['ai_knowledge', 'knowledge'], ['ai_qa_cache', 'cache'], ['ai_audit_log', 'audit']] as const) {
        const before = rows(t).length
        tables[t] = rows(t).filter((r) => !(r.tenant_id === a.p_tenant && r.user_id === a.p_user))
        out[name] = before - tables[t].length
      }
      return out
    },
  }

  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const path = url.pathname.replace(/^\/rest\/v1\//, '')
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    const method = init.method ?? 'GET'
    calls.push({ method, url, path, body })
    if (opts.missing) return new Response(JSON.stringify({ code: 'PGRST205', message: "Could not find the table 'public.ai_facts' in the schema cache" }), { status: 404 })
    if (opts.failStatus) return new Response('{}', { status: opts.failStatus })
    if (path.startsWith('rpc/')) {
      const fn = rpc[path.slice(4)]
      return fn ? new Response(JSON.stringify(fn(body)), { status: 200 }) : new Response(JSON.stringify({ code: 'PGRST202' }), { status: 404 })
    }
    const q = url.searchParams
    const list = rows(path)
    const now = new Date().toISOString()
    if (method === 'GET') {
      let out = list.filter((r) => matches(r, q))
      const order = q.get('order')
      if (order) {
        const [col, dir] = order.split('.')
        out = [...out].sort((a, b) => (a[col] > b[col] ? 1 : a[col] < b[col] ? -1 : 0) * (dir === 'desc' ? -1 : 1))
      }
      return new Response(JSON.stringify(out.slice(0, Number(q.get('limit') ?? 1000))), { status: 200 })
    }
    if (method === 'POST') {
      const items = Array.isArray(body) ? body : [body]
      const conflict = q.get('on_conflict')?.split(',')
      const out = items.map((b: Row) => {
        const ex = conflict ? list.find((r) => conflict.every((c) => r[c] === b[c])) : undefined
        const emb = 'embedding' in b ? vec(b.embedding) : undefined
        if (ex) return Object.assign(ex, b, emb !== undefined ? { embedding: emb } : {}, { updated_at: now })
        const row = { id: uuid(), created_at: now, updated_at: now, deleted_at: null, ...b, ...(emb !== undefined ? { embedding: emb } : {}) }
        list.push(row)
        return row
      })
      return new Response(JSON.stringify(out), { status: 201 })
    }
    if (method === 'PATCH') {
      const hit = list.filter((r) => matches(r, q))
      for (const r of hit) Object.assign(r, body, 'embedding' in body ? { embedding: vec(body.embedding) } : {}, { updated_at: now })
      return new Response(JSON.stringify(hit), { status: 200 })
    }
    if (method === 'DELETE') {
      tables[path] = list.filter((r) => !matches(r, q))
      return new Response('', { status: 204 })
    }
    return new Response('{}', { status: 405 })
  })

  return { fetch: fetchImpl as unknown as typeof fetch, tables, calls, rows }
}

/** deterministic bag-of-words embedding (768-d), so similar wording gives a high cosine without a network */
export function hashEmbed(text: string): number[] {
  const v = new Array(768).fill(0)
  for (const w of tokenize(text)) {
    let h = 2166136261
    for (const ch of w) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
    v[Math.abs(h) % 768] += 1
  }
  return normalizeVector(v.some((x) => x) ? v : v.map((_, i) => (i === 0 ? 1 : 0)))
}

export const TENANT_A = 'aaaaaaaa-1111-4111-8111-111111111111'
export const TENANT_B = 'bbbbbbbb-2222-4222-8222-222222222222'
export const SB_URL = 'https://proj.supabase.co'
