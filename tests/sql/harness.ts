import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import { vector } from '@electric-sql/pglite-pgvector'

/**
 * In-process Postgres (PGlite) with the small slice of Supabase the migrations rely on: the auth schema and auth.uid()/role()
 * read from the same `request.jwt.claim.*` settings PostgREST sets, the anon / authenticated / service_role roles with
 * Supabase's default grants, storage tables and the realtime publication. Every file in supabase/migrations is then applied in
 * order, exactly as written. This is a real Postgres, but it is NOT Supabase: PostgREST, GoTrue and Realtime are not running.
 */
const SHIM = `
create schema if not exists auth;
create schema if not exists extensions;
create schema if not exists storage;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
grant usage on schema public, auth, extensions, storage to anon, authenticated, service_role;
create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb, created_at timestamptz not null default now());
create or replace function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
create or replace function auth.role() returns text language sql stable as $f$ select nullif(current_setting('request.jwt.claim.role', true), '') $f$;
create or replace function auth.jwt() returns jsonb language sql stable as $f$ select jsonb_build_object('sub', auth.uid(), 'role', auth.role()) $f$;
grant execute on all functions in schema auth to anon, authenticated, service_role;
grant select on auth.users to service_role;
create table if not exists storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
alter table storage.objects enable row level security;
create or replace function storage.foldername(name text) returns text[] language sql immutable as $f$ select string_to_array(name, '/') $f$;
do $$ begin if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then create publication supabase_realtime; end if; end $$;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`

export const MIGRATIONS_DIR = join(process.cwd(), 'supabase/migrations')
/** 0650 needs the pgmq extension, which PGlite does not ship; it is covered by static tests and must be applied to a real Supabase project. */
export const migrationFiles = () => readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql') && !f.startsWith('0650_')).sort()

export interface TestDb {
  pg: PGlite
  /** run as a signed-in user (role authenticated, auth.uid() = id), or anon / service_role, inside one transaction (committed on success) */
  as: <T>(who: { user: string } | 'anon' | 'service_role', fn: (q: Query) => Promise<T>) => Promise<T>
  /** run as the database owner (superuser, bypasses RLS) */
  q: Query
  addUser: (email: string) => Promise<string>
  close: () => Promise<void>
}
export type Query = <R = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<R[]>

export async function createTestDb(opts: { upTo?: string } = {}): Promise<TestDb> {
  const pg = await PGlite.create({ extensions: { vector, pgcrypto, btree_gist } })
  await pg.exec(SHIM)
  for (const f of migrationFiles()) {
    if (opts.upTo && f > opts.upTo) break
    try {
      await pg.exec(readFileSync(join(MIGRATIONS_DIR, f), 'utf8'))
    } catch (e) {
      throw new Error(`migration ${f} failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const q: Query = async (sql, params) => (await pg.query(sql, params as never[])).rows as never
  const as: TestDb['as'] = async (who, fn) => {
    const role = who === 'anon' ? 'anon' : who === 'service_role' ? 'service_role' : 'authenticated'
    const sub = typeof who === 'object' ? who.user : ''
    return pg.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', $2, true)`, [sub, role])
      await tx.exec(`set local role ${role}`)
      const run: Query = async (sql, params) => (await tx.query(sql, params as never[])).rows as never
      return fn(run)
    })
  }
  let n = 0
  const addUser = async (email: string) => {
    n += 1
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    await q(`insert into auth.users (id, email) values ($1, $2)`, [id, email])
    return id
  }
  return { pg, q, as, addUser, close: () => pg.close() }
}

/**
 * A PostgREST-like `rpc(fn, args)` client over PGlite, acting as one signed-in user (or the service role): the same shape the
 * server's CrmRepository gets from supabase-js, so the real data access layer runs against the real SQL.
 */
export function rpcClient(db: TestDb, who: { user: string } | 'service_role' | 'anon') {
  return {
    async rpc(fn: string, args: Record<string, unknown> = {}) {
      if (!/^[a-z_][a-z0-9_]*$/.test(fn)) throw new Error('bad function name')
      const keys = Object.keys(args)
      const params = keys.map((k) => {
        const v = args[k]
        return v !== null && typeof v === 'object' ? JSON.stringify(v) : v
      })
      const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`
      try {
        const rows = await db.as(who, (q) => q<{ r: unknown }>(sql, params))
        return { data: rows[0]?.r ?? null, error: null }
      } catch (e) {
        const err = e as { code?: string; message: string; detail?: string; hint?: string }
        return { data: null, error: { code: err.code, message: err.message, details: err.detail ?? null, hint: err.hint ?? null } }
      }
    },
  }
}

/** The SQLSTATE and message of a failed statement (PGlite surfaces Postgres errors as DatabaseError with `code`). */
export async function pgError(p: Promise<unknown>): Promise<{ code?: string; message: string; detail?: string }> {
  try {
    await p
  } catch (e) {
    const err = e as { code?: string; message: string; detail?: string }
    return { code: err.code, message: err.message, detail: err.detail }
  }
  throw new Error('expected the statement to fail, but it succeeded')
}
