import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, migrationFiles, type TestDb } from './harness'

let db: TestDb
beforeAll(async () => {
  db = await createTestDb()
}, 120_000)
afterAll(async () => db?.close())

describe('every migration applies on a real Postgres (PGlite)', () => {
  it('applies all files in order', async () => {
    const rows = await db.q<{ n: number }>(`select count(*)::int as n from pg_tables where schemaname = 'public'`)
    expect(rows[0].n).toBeGreaterThan(40)
    expect(migrationFiles().length).toBeGreaterThan(15)
  })
  it('signed-in requests see auth.uid()', async () => {
    const id = await db.addUser('smoke@example.com')
    const r = await db.as({ user: id }, (q) => q<{ uid: string }>(`select auth.uid()::text as uid`))
    expect(r[0].uid).toBe(id)
  })
})
