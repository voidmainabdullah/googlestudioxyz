import type { Ctx } from '#/server/context'

/**
 * A tiny in-memory stand-in for the Supabase client: just enough of the query builder (select / insert / update / upsert, eq / neq / in /
 * gte / order / limit / range, single / maybeSingle) for the owner API, entitlements and pricing code to run unchanged against it.
 * `rpc` records every call and answers with a registered handler.
 */
type Row = Record<string, any>
type Result = { data: any; error: { message: string; code?: string } | null; count?: number | null }

class Query implements PromiseLike<Result> {
  private filters: ((r: Row) => boolean)[] = []
  private mode: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select'
  private payload: Row | null = null
  private conflict: string[] = []
  private returning = false
  private orderBy: { col: string; asc: boolean } | null = null
  private max: number | null = null
  private one: 'single' | 'maybe' | null = null
  private head = false
  private wantCount = false

  constructor(private db: FakeDb, private table: string) {}

  select(_cols?: string, opts?: { count?: string; head?: boolean }) {
    if (this.mode === 'select') {
      this.head = !!opts?.head
      this.wantCount = !!opts?.count
    } else this.returning = true
    return this
  }
  insert(row: Row) { this.mode = 'insert'; this.payload = row; return this }
  update(row: Row) { this.mode = 'update'; this.payload = row; return this }
  delete() { this.mode = 'delete'; return this }
  upsert(row: Row, opts?: { onConflict?: string }) { this.mode = 'upsert'; this.payload = row; this.conflict = (opts?.onConflict ?? 'id').split(','); return this }
  eq(col: string, val: unknown) { this.filters.push((r) => r[col] === val); return this }
  neq(col: string, val: unknown) { this.filters.push((r) => r[col] !== val); return this }
  in(col: string, vals: unknown[]) { this.filters.push((r) => vals.includes(r[col])); return this }
  gte(col: string, val: any) { this.filters.push((r) => r[col] >= val); return this }
  ilike() { return this }
  /** PostgREST `or("a.eq.x,b.eq.y")`; anything it cannot read is ignored (as before) */
  or(expr?: string) {
    const parts = String(expr ?? '').split(',').map((p) => p.split('.'))
    if (parts.length && parts.every((p) => p.length >= 3 && p[1] === 'eq')) this.filters.push((r) => parts.some(([col, , ...v]) => String(r[col!]) === v.join('.')))
    return this
  }
  order(col: string, o?: { ascending?: boolean }) { this.orderBy = { col, asc: o?.ascending !== false }; return this }
  limit(n: number) { this.max = n; return this }
  range(from: number, to: number) { this.max = to - from + 1; return this }
  single() { this.one = 'single'; return this }
  maybeSingle() { this.one = 'maybe'; return this }

  then<A = Result, B = never>(ok?: ((v: Result) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    return Promise.resolve(this.run()).then(ok, bad)
  }

  private run(): Result {
    const rows = (this.db.tables[this.table] ??= [])
    const match = (r: Row) => this.filters.every((f) => f(r))
    let out: Row[] = []
    if (this.mode === 'select') {
      out = rows.filter(match)
      if (this.orderBy) {
        const { col, asc } = this.orderBy
        out = [...out].sort((a, b) => (a[col] > b[col] ? 1 : a[col] < b[col] ? -1 : 0) * (asc ? 1 : -1))
      }
      const count = out.length
      if (this.max !== null) out = out.slice(0, this.max)
      if (this.head) return { data: null, error: null, count }
      return this.shape(out.map((r) => ({ ...r })), this.wantCount ? count : null)
    }
    if (this.mode === 'insert') {
      const row: Row = { id: crypto.randomUUID(), ...this.payload }
      // Postgres defaults created_at to now(); the fake needs it to be strictly increasing so `order('created_at')` means something
      if (this.table.startsWith('geni_') && row.created_at === undefined) row.created_at = new Date(Date.UTC(2026, 0, 1) + this.db.seq++ * 1000).toISOString()
      const dup = this.db.uniqueViolation?.(this.table, row, rows)
      if (dup) return { data: null, error: { message: dup, code: '23505' } }
      rows.push(row)
      out = [row]
    } else if (this.mode === 'delete') {
      out = rows.filter(match)
      this.db.tables[this.table] = rows.filter((r) => !match(r))
      // the real tables cascade from a conversation to its messages and task executions
      if (this.table === 'geni_conversations') for (const t of ['geni_messages', 'geni_task_executions']) this.db.tables[t] = (this.db.tables[t] ?? []).filter((r) => !out.some((c) => c.id === r.conversation_id))
    } else if (this.mode === 'update') {
      out = rows.filter(match)
      for (const r of out) Object.assign(r, this.payload)
    } else {
      const hit = rows.find((r) => this.conflict.every((c) => r[c] === this.payload![c]))
      if (hit) Object.assign(hit, this.payload)
      else rows.push({ ...this.payload })
      out = [hit ?? rows[rows.length - 1]!]
    }
    return this.returning ? this.shape(out.map((r) => ({ ...r })), null) : { data: null, error: null }
  }

  private shape(out: Row[], count: number | null): Result {
    if (this.one === 'single') return out.length === 1 ? { data: out[0], error: null, count } : { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' }, count }
    if (this.one === 'maybe') return { data: out[0] ?? null, error: null, count }
    return { data: out, error: null, count }
  }
}

export class FakeDb {
  tables: Record<string, Row[]> = {}
  seq = 0
  rpcCalls: { fn: string; args: Record<string, any> }[] = []
  rpcHandlers: Record<string, (args: Record<string, any>) => unknown> = {}
  uniqueViolation?: (table: string, row: Row, rows: Row[]) => string | null

  from(table: string) { return new Query(this, table) }
  rpc(fn: string, args: Record<string, any> = {}) {
    this.rpcCalls.push({ fn, args })
    const data = this.rpcHandlers[fn]?.(args) ?? {}
    return Promise.resolve({ data, error: null })
  }
}

export const OWNER_ID = '00000000-0000-4000-8000-0000000000a1'
export const USER_ID = '00000000-0000-4000-8000-0000000000b2'

export function ctxFor(db: FakeDb, userId: string, email = 'someone@example.com'): Ctx {
  const client = db as any
  return { config: { ownerEmails: [] } as any, userId, email, emailConfirmed: true, token: 'test-token', admin: client, db: client }
}

export const FREE_ID = '10000000-0000-4000-8000-000000000001'
export const PLUS_ID = '10000000-0000-4000-8000-000000000002'
export const GIB = 1024 ** 3

/** Free + Plus plans, a few limits, the feature matrix, pricing content with a PUBLISHED snapshot, an owner and a Plus subscriber. */
export function seedDb(): FakeDb {
  const db = new FakeDb()
  db.tables.plans = [
    { id: FREE_ID, slug: 'free', display_name: 'Free Forever', description: 'Try it', is_active: true, is_free: true, is_enterprise: false, show_on_pricing: true, subscribable: false, monthly_price_cents: 0, annual_price_cents: 0, currency: 'usd', monthly_credits: 0, credits_roll_over: false, storage_bytes: GIB, provider_plan_id_monthly: null, provider_plan_id_yearly: null, enterprise_info: '', sort_order: 10 },
    { id: PLUS_ID, slug: 'plus', display_name: 'Plus', description: 'More', is_active: true, is_free: false, is_enterprise: false, show_on_pricing: true, subscribable: true, monthly_price_cents: 700, annual_price_cents: 5988, currency: 'usd', monthly_credits: 1000, credits_roll_over: false, storage_bytes: 10 * GIB, provider_plan_id_monthly: 'plan_m', provider_plan_id_yearly: 'plan_y', enterprise_info: '', sort_order: 20 },
  ]
  db.tables.plan_limits = [
    { plan_id: FREE_ID, limit_key: 'daily_ai_operations', value: 20 },
    { plan_id: PLUS_ID, limit_key: 'daily_ai_operations', value: 300 },
    { plan_id: FREE_ID, limit_key: 'files', value: 100 },
    { plan_id: PLUS_ID, limit_key: 'files', value: 5000 },
    { plan_id: PLUS_ID, limit_key: 'max_file_bytes', value: 52428800 },
  ]
  db.tables.feature_registry = [
    { key: 'studio_ai', label: 'Studio AI', description: '', category: 'ai', supports_limit: true, sort_order: 10 },
    { key: 'cloud_storage', label: 'Cloud storage', description: '', category: 'storage', supports_limit: false, sort_order: 30 },
  ]
  db.tables.plan_features = [
    { plan_id: FREE_ID, feature_key: 'studio_ai', mode: 'limited', limit_value: 10 },
    { plan_id: PLUS_ID, feature_key: 'studio_ai', mode: 'free', limit_value: null },
    { plan_id: FREE_ID, feature_key: 'cloud_storage', mode: 'free', limit_value: null },
    { plan_id: PLUS_ID, feature_key: 'cloud_storage', mode: 'free', limit_value: null },
  ]
  db.tables.ai_action_costs = [{ action_key: 'generation', label: 'AI generation', description: '', feature_key: 'studio_ai', credits: 3, is_active: true }]
  db.tables.free_credit_settings = [{ id: true, enabled: true, recurring_enabled: true, credits_per_grant: 5, interval_hours: 24, duration_days: 3, expire_unused: false, expiry_hours: 72 }]
  const plusFeatures = [{ icon: 'Sparkles', label: '{credits} credits every month', highlight: true }, { icon: 'HardDrive', label: '{storage} private file storage', highlight: false }, { icon: 'Zap', label: 'Up to {daily_ai_operations} AI actions a day', highlight: false }]
  db.tables.plan_display = [
    { plan_id: FREE_ID, subtitle: '', description: '', price_display_text: null, billing_note: '', badge_text: '', cta_text: 'Start free', visible: true, highlighted: false, custom_info: '', features: [{ icon: 'Sparkles', label: '{free_credits} free credits every {free_every}', highlight: false }] },
    { plan_id: PLUS_ID, subtitle: 'Daily builders', description: '', price_display_text: null, billing_note: '', badge_text: 'Most popular', cta_text: 'Choose Plus', visible: true, highlighted: false, custom_info: '', features: plusFeatures },
  ]
  // the owner published an earlier version: its prices are 700 / 5988 and its rows still hold the raw {tokens}
  const published = {
    headline: 'Pricing', subheadline: '', monthlyLabel: 'Monthly', yearlyLabel: 'Yearly', yearlyNote: 'Billed yearly', footerNote: '', publishedAt: '2026-01-01T00:00:00.000Z',
    cards: [
      { planId: PLUS_ID, slug: 'plus', name: 'Plus', subtitle: 'Daily builders', description: 'More', monthlyPriceCents: 700, annualPriceCents: 5988, currency: 'usd', priceDisplayText: null, billingNote: '', badgeText: 'Most popular', ctaText: 'Choose Plus', highlighted: false, recommended: true, customInfo: '', isFree: false, isEnterprise: false, subscribable: true, features: plusFeatures },
    ],
  }
  db.tables.pricing_page_config = [{ id: true, headline: 'Pricing', subheadline: '', monthly_label: 'Monthly', yearly_label: 'Yearly', yearly_note: 'Billed yearly', footer_note: '', recommended_plan_id: PLUS_ID, published_snapshot: published, published_at: '2026-01-01T00:00:00.000Z', published_by: OWNER_ID, updated_at: '2026-01-01T00:00:00.000Z' }]
  db.tables.user_roles = [{ user_id: OWNER_ID, role: 'owner' }]
  db.tables.user_subscriptions = [{ id: 's1', user_id: USER_ID, plan_id: PLUS_ID, status: 'active', billing_interval: 'monthly', current_period_end: '2999-01-01T00:00:00Z', cancel_at_period_end: false, provider: 'whop', created_at: '2026-01-01T00:00:00Z' }]
  db.uniqueViolation = (table, row, rows) => (table === 'plans' && rows.some((r) => r.slug === row.slug) ? 'duplicate key value violates unique constraint "plans_slug_key"' : null)
  return db
}

export const jsonRequest = (method: string, resource: string, body?: unknown) =>
  new Request(`http://test.local/api/owner/${resource}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } })
