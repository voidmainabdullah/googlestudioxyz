import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const sql = readFileSync(join(process.cwd(), 'supabase/migrations/0300_ai_memory.sql'), 'utf8')
const code = sql.replace(/--.*$/gm, '')
const TABLES = ['ai_conversations', 'ai_summaries', 'ai_facts', 'ai_knowledge', 'ai_qa_cache', 'ai_audit_log']

const tableBody = (t: string) => new RegExp(`create table if not exists public\\.${t} \\(([\\s\\S]*?)\\n\\);`).exec(code)?.[1] ?? ''
const fnBody = (f: string) => new RegExp(`create or replace function public\\.${f}\\([\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$;`).exec(code)?.[1] ?? ''

describe('0300 AI memory migration', () => {
  it('is idempotent and enables pgvector', () => {
    expect(code).toMatch(/create extension if not exists vector/)
    expect(code.match(/create table (?!if not exists)/g)).toBeNull()
    expect(code.match(/create index (?!if not exists)/g)).toBeNull()
    expect(code.match(/create policy/g)?.length).toBe(code.match(/drop policy if exists/g)?.length)
  })

  it.each(TABLES)('%s has tenant_id, user_id, created_at, deleted_at, provenance and RLS', (t) => {
    const body = tableBody(t)
    for (const col of ['tenant_id uuid not null', 'user_id uuid not null', 'created_at timestamptz', 'deleted_at timestamptz', 'provenance jsonb']) expect(body, `${t}.${col}`).toContain(col)
    expect(code).toContain(`alter table public.${t} enable row level security`)
    // clients never write: only the service role does
    expect(code).toMatch(new RegExp(`revoke (insert, update, delete|all) on public\\.${t} from anon, authenticated`))
    const policy = new RegExp(`create policy \\w+ on public\\.${t} [^;]*using \\(tenant_id = auth\\.uid\\(\\)`).test(code)
    expect(policy || t === 'ai_qa_cache').toBe(true)
  })

  it('has HNSW indexes on every vector column and GIN full-text indexes', () => {
    for (const t of ['ai_conversations', 'ai_summaries', 'ai_facts', 'ai_knowledge', 'ai_qa_cache']) {
      expect(tableBody(t)).toContain('embedding extensions.vector(768)')
      expect(code).toMatch(new RegExp(`on public\\.${t} using hnsw \\(embedding extensions\\.vector_cosine_ops\\)`))
    }
    for (const t of ['ai_conversations', 'ai_summaries', 'ai_facts', 'ai_knowledge']) expect(code).toMatch(new RegExp(`on public\\.${t} using gin \\(fts\\)`))
    expect(tableBody('ai_qa_cache')).toMatch(/expires_at timestamptz not null/)
    expect(tableBody('ai_qa_cache')).toMatch(/hit_count integer/)
    expect(tableBody('ai_facts')).toMatch(/version integer/)
    expect(tableBody('ai_facts')).toMatch(/confidence real/)
  })

  it('ai_hybrid_search filters tenant, user and deleted_at in every branch and fuses with RRF', () => {
    const body = fnBody('ai_hybrid_search')
    const branches = body.match(/from public\.ai_\w+ \w+\s+where/g) ?? []
    expect(branches.length).toBe(8)
    const wheres = body.split(/from public\.ai_\w+ \w+\s+where/).slice(1)
    for (const w of wheres) {
      const clause = w.slice(0, 260)
      expect(clause).toMatch(/\.tenant_id = p_tenant/)
      expect(clause).toMatch(/\.user_id = p_user/)
      expect(clause).toMatch(/\.deleted_at is null/)
    }
    expect(body).toMatch(/1\.0 \/ \(60 \+ dense\.r\)/)
    expect(body).toMatch(/1\.0 \/ \(60 \+ lex\.r\)/)
    expect(body).toMatch(/raise exception/)
  })

  it('ai_forget purges every memory table and the cache for one tenant/user', () => {
    const body = fnBody('ai_forget')
    for (const t of TABLES) expect(body).toMatch(new RegExp(`delete from public\\.${t} where tenant_id = p_tenant and user_id = p_user`))
  })

  it('every function is service-role only', () => {
    for (const f of ['ai_hybrid_search', 'ai_cache_lookup', 'ai_upsert_fact', 'ai_forget', 'ai_purge_expired_cache']) {
      expect(code).toMatch(new RegExp(`revoke all on function public\\.${f}\\([^)]*\\) from public, anon, authenticated`))
      expect(code).toMatch(new RegExp(`grant execute on function public\\.${f}\\([^)]*\\) to service_role`))
    }
  })
})
