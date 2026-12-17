import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(process.cwd(), 'supabase/migrations')
const sql = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => [f, readFileSync(join(dir, f), 'utf8')] as const)
const created = new Map<string, string>()
const secured = new Set<string>()
for (const [f, s] of sql) {
  for (const m of s.matchAll(/create table (?:if not exists )?(?:public\.)?"?(\w+)"?/gi)) created.set(m[1], f)
  for (const m of s.matchAll(/alter table (?:if exists )?(?:only )?(?:public\.)?"?(\w+)"? enable row level security/gi)) secured.add(m[1])
}

describe('migrations keep every table behind row level security', () => {
  it('declares tables', () => expect(created.size).toBeGreaterThan(40))
  it('enables RLS on every table a migration creates', () => {
    expect([...created.keys()].filter((t) => !secured.has(t))).toEqual([])
  })
  it('never disables RLS or grants anon write access', () => {
    for (const [f, s] of sql) {
      expect(/disable row level security/i.test(s), f).toBe(false)
      expect(/grant\s+(insert|update|delete|all)[^;]*\bto\s+anon\b/i.test(s), f).toBe(false)
    }
  })
  it('never drops or truncates tables', () => {
    for (const [f, s] of sql) expect(/\b(drop table|truncate)\b/i.test(s.replace(/--.*$/gm, '').replace(/\brevoke\b[^;]*;/gi, '').replace(/\balter default privileges\b[^;]*;/gi, '')), f).toBe(false)
  })
})
