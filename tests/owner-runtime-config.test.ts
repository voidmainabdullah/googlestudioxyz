import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readServerEnv } from '#/genius/server/env'
import { checkOrigin, handleOwnerConfig, rateLimit, requireRecentSignIn, resetConfigRateLimits, scrub } from '#/server/config/api'
import { ConfigCryptoError, keyringFromEnv, openConfigValue, sealConfigValue } from '#/server/config/crypto'
import { parseDotenv } from '#/server/config/dotenv'
import { classifyKey, DYNAMIC_KEYS, getKeyDef, refusalReason, validateValue } from '#/server/config/registry'
import { buildSnapshot, currentSnapshot, overlayFrom, resolveKey, setRuntimeSnapshot } from '#/server/config/runtime'
import { activateVersion, bulkUpdate, listConfig, removeKey, updateKey, type ConfigDeps } from '#/server/config/service'
import { readConfig } from '#/server/env'
import { ApiError } from '#/server/http'
import { handleOwner } from '#/server/ownerApi'
import { MemoryConfigStore } from './configMemoryStore'
import { ctxFor, OWNER_ID, seedDb, USER_ID } from './fakeSupabase'

// Placeholder values only: none of these is a real credential.
const ENC = 'unit-test-encryption-key-not-a-real-secret-0001'
const GEM_OLD = 'placeholder-gemini-key-old-AAAAAAAAAAAA'
const GEM_NEW = 'placeholder-gemini-key-new-BBBBBBBBBBBB'
const WHOP_KEY = 'placeholder-whop-key-CCCCCCCCCCCC'
const HOOK = 'placeholder-webhook-secret-DDDDDDDDDD'

/** Gemini accepts exactly the keys in `good`; Whop accepts WHOP_KEY and company biz_test1234. */
function fakeFetch(good: string[] = [GEM_NEW, GEM_OLD]) {
  const calls: string[] = []
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push(url)
    const h = new Headers(init?.headers)
    if (url.includes('generativelanguage')) {
      if (!good.includes(h.get('x-goog-api-key') ?? '')) return new Response('{"error":{"message":"API key not valid"}}', { status: 400 })
      if (/\/models\/[^?]+$/.test(url)) return url.includes('gemini-does-not-exist') ? new Response('{}', { status: 404 }) : Response.json({ supportedGenerationMethods: ['generateContent'] })
      return Response.json({ models: [{ name: 'models/gemini-3.5-flash' }] })
    }
    if (url.includes('api.whop.com')) {
      if (h.get('authorization') !== `Bearer ${WHOP_KEY}`) return new Response('{}', { status: 401 })
      if (url.includes('/companies/')) return url.endsWith('/biz_test1234') ? Response.json({ id: 'biz_test1234', title: 'Test Co' }) : new Response('{}', { status: 404 })
      return Response.json({ data: [] })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch
  return { f, calls }
}

const actor = { id: OWNER_ID, email: 'owner@example.com' }
const depsFor = (store: MemoryConfigStore, env: Record<string, string> = {}, f = fakeFetch().f): ConfigDeps => ({ store, env: { INTEGRATIONS_ENCRYPTION_KEY: ENC, ...env }, actor, fetch: f })
const req = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://test.local/api/owner/runtime-config${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })

beforeEach(() => {
  setRuntimeSnapshot(null)
  resetConfigRateLimits()
})
afterEach(() => setRuntimeSnapshot(null))

describe('owner authorisation', () => {
  it('rejects a signed-in non-owner on every runtime-config endpoint, before touching the store', async () => {
    const db = seedDb()
    const store = new MemoryConfigStore()
    for (const [m, p, body] of [['GET', '', undefined], ['POST', '/update', { key: 'GEMINI_API_KEY', value: GEM_NEW }], ['POST', '/bulk', { text: `GEMINI_API_KEY=${GEM_NEW}`, dryRun: false }], ['DELETE', '/key/GEMINI_API_KEY', { confirm: 'GEMINI_API_KEY' }]] as const) {
      await expect(handleOwnerConfig(ctxFor(db, USER_ID), m, p.replace(/^\//, ''), req(m, p, body), { store, env: { INTEGRATIONS_ENCRYPTION_KEY: ENC } })).rejects.toMatchObject({ status: 403 })
      await expect(handleOwner(ctxFor(db, USER_ID), m, `runtime-config${p}`, req(m, p, body))).rejects.toMatchObject({ status: 403 })
    }
    expect(store.rows).toHaveLength(0)
    expect(store.auditRows).toHaveLength(0)
  })

  it('lets the owner list the configuration', async () => {
    const out = (await handleOwnerConfig(ctxFor(seedDb(), OWNER_ID), 'GET', '', req('GET', ''), { store: new MemoryConfigStore(), env: { INTEGRATIONS_ENCRYPTION_KEY: ENC } })) as any
    expect(out.ok).toBe(true)
    expect(out.keys.find((k: any) => k.key === 'WHOP_API_KEY')).toMatchObject({ management: 'platform', editable: false })
  })

  it('refuses cross-site writes and enforces rate limits and step-up', () => {
    expect(() => checkOrigin(req('POST', '/update', {}, { origin: 'https://evil.example' }), {})).toThrow(ApiError)
    expect(() => checkOrigin(req('POST', '/update', {}, { 'sec-fetch-site': 'cross-site' }), {})).toThrow(ApiError)
    expect(() => checkOrigin(req('POST', '/update', {}, { origin: 'http://test.local' }), {})).not.toThrow()
    for (let i = 0; i < 20; i++) rateLimit('u1', 'write', 1000)
    expect(() => rateLimit('u1', 'write', 1000)).toThrow(/Too many/)
    expect(() => rateLimit('u1', 'write', 70_000)).not.toThrow()
    const tok = (amr: unknown) => `x.${btoa(JSON.stringify({ amr })).replace(/=+$/, '')}.y`
    expect(() => requireRecentSignIn(tok([{ method: 'password', timestamp: 1000 }]), 1000 * 1000 + 13 * 3600 * 1000)).toThrow(/sign in again/)
    expect(() => requireRecentSignIn(tok([{ method: 'password', timestamp: 1000 }]), 1000 * 1000 + 3600 * 1000)).not.toThrow()
  })
})

describe('secrets are write-only', () => {
  it('never returns, stores or audits a plaintext secret', async () => {
    const store = new MemoryConfigStore()
    const ctx = ctxFor(seedDb(), OWNER_ID)
    const out = await handleOwnerConfig(ctx, 'POST', 'update', req('POST', '/update', { key: 'GEMINI_API_KEY', value: GEM_NEW }), { store, env: { INTEGRATIONS_ENCRYPTION_KEY: ENC }, fetch: fakeFetch().f })
    const list = await handleOwnerConfig(ctx, 'GET', '', req('GET', ''), { store, env: { INTEGRATIONS_ENCRYPTION_KEY: ENC } })
    const audit = await handleOwnerConfig(ctx, 'GET', 'audit', req('GET', '/audit'), { store, env: { INTEGRATIONS_ENCRYPTION_KEY: ENC } })
    expect((out as any).activated).toBe(true)
    for (const blob of [out, list, audit, store.rows, store.auditRows]) expect(JSON.stringify(blob)).not.toContain(GEM_NEW)
    const gem = (list as any).keys.find((k: any) => k.key === 'GEMINI_API_KEY')
    expect(gem).toMatchObject({ source: 'owner', display: 'Configured — value hidden', activeVersion: 1 })
  })

  it('shows non-secret values but hides deployment secrets', async () => {
    const { keys } = await listConfig(depsFor(new MemoryConfigStore(), { WHOP_COMPANY_ID: 'biz_test1234', WHOP_API_KEY: WHOP_KEY }))
    expect(keys.find((k) => k.key === 'WHOP_COMPANY_ID')!.display).toBe('biz_test1234')
    expect(keys.find((k) => k.key === 'WHOP_API_KEY')).toMatchObject({ source: 'platform', display: 'Configured — value hidden' })
    expect(JSON.stringify(keys)).not.toContain(WHOP_KEY)
  })

  it('scrub() redacts a submitted secret that would leak into a response', () => {
    expect(scrub({ message: `bad key ${GEM_NEW}` }, [GEM_NEW])).toEqual({ message: 'bad key [redacted]' })
    expect(scrub({ ok: true }, [GEM_NEW])).toEqual({ ok: true })
  })
})

describe('dotenv parser', () => {
  it('reads assignments, quotes, escapes, export and comments', () => {
    const r = parseDotenv(['# comment', '', 'export WHOP_COMPANY_ID=biz_abc123 # trailing', 'A="x y \\"q\\" \\n"', "B='raw \\n # kept'", 'C=', 'D=a#b'].join('\n'))
    expect(r.errors).toEqual([])
    expect(r.entries.map((e) => [e.key, e.value])).toEqual([['WHOP_COMPANY_ID', 'biz_abc123'], ['A', 'x y "q" \n'], ['B', 'raw \\n # kept'], ['C', ''], ['D', 'a#b']])
  })
  it('rejects malformed lines, bad names, unclosed quotes and duplicates (by line)', () => {
    const r = parseDotenv(['NOEQUALS', 'lower=1', '=x', 'Q="open', 'K=1', 'K=2', 'R="ok" junk'].join('\n'))
    expect(r.entries.map((e) => e.key)).toEqual(['K'])
    expect(r.errors.map((e) => e.line)).toEqual([1, 2, 3, 4, 6, 7])
    expect(r.errors.find((e) => e.line === 6)!.error).toMatch(/Duplicate key \(first set on line 5\)/)
    expect(JSON.stringify(r.errors)).not.toContain('open')
  })
})

describe('bulk updates are atomic', () => {
  const seeded = async () => {
    const store = new MemoryConfigStore()
    const deps = depsFor(store)
    await updateKey(deps, { key: 'WHOP_COMPANY_ID', value: 'biz_old1234', activate: 'now' })
    return { store, deps }
  }
  const values = async (deps: ConfigDeps) => Object.fromEntries((await listConfig(deps)).keys.filter((k) => k.source === 'owner').map((k) => [k.key, k.display]))

  it('dry run previews add / replace without writing, and never echoes secrets', async () => {
    const { store, deps } = await seeded()
    const before = store.rows.length
    const out = await bulkUpdate(deps, { text: `WHOP_COMPANY_ID=biz_new1234\nWHOP_WEBHOOK_SECRET="${HOOK}"`, dryRun: true, activate: 'now' })
    expect(out).toMatchObject({ ok: true, applied: false })
    expect(out.items.map((i) => [i.key, i.action, i.preview])).toEqual([['WHOP_COMPANY_ID', 'replace', 'biz_new1234'], ['WHOP_WEBHOOK_SECRET', 'add', undefined]])
    expect(JSON.stringify(out)).not.toContain(HOOK)
    expect(store.rows.length).toBe(before)
  })

  it('one invalid value blocks the whole batch', async () => {
    const { store, deps } = await seeded()
    const before = JSON.stringify(store.rows)
    const out = await bulkUpdate(deps, { text: `WHOP_COMPANY_ID=biz_new1234\nGEMINI_TEMPERATURE=9`, dryRun: false, activate: 'now' })
    expect(out.ok).toBe(false)
    expect(out.items.find((i) => i.key === 'GEMINI_TEMPERATURE')!.error).toMatch(/between 0 and 2/)
    expect(JSON.stringify(store.rows)).toBe(before)
  })

  it('a forbidden or reserved key blocks the whole batch', async () => {
    const { deps } = await seeded()
    for (const bad of [`WHOP_API_KEY=${WHOP_KEY}`, 'SUPABASE_SERVICE_ROLE_KEY=placeholder-value', 'GENIUS_E2E_NO_AUTH=true', 'NOT_A_REAL_SETTING=1']) {
      const out = await bulkUpdate(deps, { text: `WHOP_COMPANY_ID=biz_new1234\n${bad}`, dryRun: false, activate: 'now' })
      expect(out.ok, bad).toBe(false)
    }
    expect(await values(deps)).toEqual({ WHOP_COMPANY_ID: 'biz_old1234' })
  })

  it('a store failure mid-batch leaves the previous configuration fully in place', async () => {
    const { store, deps } = await seeded()
    store.failAfter = 1
    await expect(bulkUpdate(deps, { text: `WHOP_COMPANY_ID=biz_new1234\nBILLING_MANAGE_URL=https://example.com/manage`, dryRun: false, activate: 'now' })).rejects.toMatchObject({ code: 'store_failed' })
    expect(await values(deps)).toEqual({ WHOP_COMPANY_ID: 'biz_old1234' })
    expect(store.rows.filter((r) => r.status === 'active')).toHaveLength(1)
  })

  it('a failed connectivity test blocks activation of the whole batch', async () => {
    const { store, deps } = await seeded()
    const before = JSON.stringify(store.rows)
    const out = await bulkUpdate({ ...deps, fetch: fakeFetch([]).f }, { text: `WHOP_COMPANY_ID=biz_new1234\nGEMINI_API_KEY=${GEM_NEW}`, dryRun: false, activate: 'after_test' })
    expect(out).toMatchObject({ ok: false, applied: false })
    expect(out.message).toMatch(/GEMINI_API_KEY/)
    expect(JSON.stringify(store.rows)).toBe(before)
  })

  it('applies every change together when all pass, testing Whop key and company as a set', async () => {
    const { deps } = await seeded()
    const out = await bulkUpdate(deps, { text: `CRM_WHOP_API_KEY=${WHOP_KEY}\nWHOP_COMPANY_ID=biz_test1234\nWHOP_WEBHOOK_SECRET=${HOOK}`, dryRun: false, activate: 'after_test' })
    expect(out).toMatchObject({ ok: true, applied: true })
    expect(out.items.every((i) => i.test?.ok)).toBe(true)
    expect(await values(deps)).toEqual({ WHOP_COMPANY_ID: 'biz_test1234', CRM_WHOP_API_KEY: 'Configured — value hidden', WHOP_WEBHOOK_SECRET: 'Configured — value hidden' })
  })

  it('a stale page (version conflict) applies nothing', async () => {
    const { deps } = await seeded()
    await expect(bulkUpdate(deps, { text: 'WHOP_COMPANY_ID=biz_new1234', dryRun: false, activate: 'now', expected: { WHOP_COMPANY_ID: '' } })).rejects.toMatchObject({ code: 'version_conflict' })
    expect(await values(deps)).toEqual({ WHOP_COMPANY_ID: 'biz_old1234' })
  })
})

describe('reserved and bootstrap keys', () => {
  it('classifies keys from the registry', () => {
    expect(classifyKey('WHOP_API_KEY')).toBe('platform')
    for (const k of ['SUPABASE_SERVICE_ROLE_KEY', 'INTEGRATIONS_ENCRYPTION_KEY', 'OWNER_EMAILS']) expect(classifyKey(k)).toBe('bootstrap')
    expect(classifyKey('GENIUS_E2E_NO_AUTH')).toBe('deployment')
    expect(classifyKey('GEMINI_API_KEY')).toBe('dynamic')
    expect(classifyKey('CRM_WHOP_API_KEY')).toBe('dynamic')
    expect(classifyKey('ANYTHING_ELSE')).toBe('unknown')
    expect(refusalReason('WHOP_API_KEY')).toMatch(/reserved Whop runtime binding/)
    expect(DYNAMIC_KEYS).not.toContain('WHOP_API_KEY')
    expect(getKeyDef('GEMINI_API_KEY')!.secret).toBe(true)
    expect(getKeyDef('WHOP_COMPANY_ID')!.secret).toBe(false)
  })

  it('refuses updates and removals of non-dynamic keys', async () => {
    const deps = depsFor(new MemoryConfigStore())
    for (const key of ['WHOP_API_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'INTEGRATIONS_ENCRYPTION_KEY', 'OWNER_EMAILS', 'GENIUS_E2E_NO_AUTH']) {
      await expect(updateKey(deps, { key, value: 'placeholder-value-1234567890', activate: 'now' })).rejects.toMatchObject({ code: 'not_editable' })
      await expect(removeKey(deps, { key, confirm: key })).rejects.toMatchObject({ code: 'not_editable' })
    }
  })

  it('never lets a stored platform/bootstrap value into the overlay', () => {
    expect(overlayFrom({ WHOP_API_KEY: 'x', SUPABASE_SERVICE_ROLE_KEY: 'y', GENIUS_E2E_NO_AUTH: 'true', GEMINI_API_KEY: 'z' })).toEqual({ GEMINI_API_KEY: 'z' })
  })

  it('validates values strictly', () => {
    expect(validateValue('WHOP_COMPANY_ID', 'nope')).toMatchObject({ ok: false })
    expect(validateValue('GENIUS_MODEL_FALLBACKS', 'gemini-3.5-flash, gemini-3.5-flash ,gemini-flash-latest')).toEqual({ ok: true, value: 'gemini-3.5-flash,gemini-flash-latest' })
    expect(validateValue('GENIUS_MAX_RETRIES', '7')).toMatchObject({ ok: false })
    expect(validateValue('BILLING_MANAGE_URL', 'http://insecure.example')).toMatchObject({ ok: false })
  })
})

describe('precedence: owner > deployment > unset, per key', () => {
  it('resolveKey follows the per-key policy', () => {
    expect(resolveKey(getKeyDef('GEMINI_API_KEY')!, 'owner', { GEMINI_API_KEY: 'env' })).toEqual({ source: 'owner', value: 'owner' })
    expect(resolveKey(getKeyDef('GEMINI_API_KEY')!, undefined, { GEMINI_API_KEY: 'env' })).toEqual({ source: 'deployment', value: 'env' })
    expect(resolveKey(getKeyDef('GEMINI_API_KEY')!, undefined, {})).toEqual({ source: 'unset', value: undefined })
    expect(resolveKey(getKeyDef('WHOP_API_KEY')!, 'owner', { WHOP_API_KEY: 'runtime' })).toEqual({ source: 'platform', value: 'runtime' })
    expect(resolveKey(getKeyDef('SUPABASE_SERVICE_ROLE_KEY')!, 'owner', {})).toEqual({ source: 'unset', value: undefined })
  })

  it('readServerEnv / readConfig use the owner value and fall back once it is invalidated', () => {
    const p = process.env
    const saved = { GEMINI_API_KEY: p.GEMINI_API_KEY, WHOP_API_KEY: p.WHOP_API_KEY }
    p.GEMINI_API_KEY = 'deployment-placeholder'
    p.WHOP_API_KEY = 'runtime-placeholder'
    try {
      setRuntimeSnapshot({ loadedAt: Date.now(), values: { GEMINI_API_KEY: 'owner-placeholder', WHOP_API_KEY: 'shadow-attempt', GEMINI_TEMPERATURE: '0.7' }, active: {}, unreadable: {} })
      expect(readServerEnv().GEMINI_API_KEY).toBe('owner-placeholder')
      expect(readServerEnv().WHOP_API_KEY).toBe('runtime-placeholder')
      expect(readConfig().ai).toMatchObject({ apiKey: 'owner-placeholder', temperature: 0.7 })
      setRuntimeSnapshot(null)
      expect(readConfig().ai.apiKey).toBe('deployment-placeholder')
      expect(readConfig().ai.temperature).toBeUndefined()
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete p[k]
      else p[k] = v
    }
  })

  it('buildSnapshot decrypts active owner values and reports unreadable ones', async () => {
    const store = new MemoryConfigStore()
    await updateKey(depsFor(store), { key: 'GEMINI_API_KEY', value: GEM_NEW, activate: 'now' })
    expect((await buildSnapshot(store, { INTEGRATIONS_ENCRYPTION_KEY: ENC })).values).toEqual({ GEMINI_API_KEY: GEM_NEW })
    const wrong = await buildSnapshot(store, { INTEGRATIONS_ENCRYPTION_KEY: 'a-different-placeholder-key-0123456789' })
    expect(wrong.values).toEqual({})
    expect(wrong.unreadable.GEMINI_API_KEY).toMatch(/different encryption key/)
  })
})

describe('rotation, rollback and removal', () => {
  it('keeps the old key active when the new one fails its test, then rotates and rolls back', async () => {
    const store = new MemoryConfigStore()
    const good = depsFor(store, {}, fakeFetch([GEM_OLD]).f)
    expect((await updateKey(good, { key: 'GEMINI_API_KEY', value: GEM_OLD, activate: 'after_test' })).activated).toBe(true)

    const failed = await updateKey(good, { key: 'GEMINI_API_KEY', value: GEM_NEW, activate: 'after_test' })
    expect(failed).toMatchObject({ ok: false, activated: false })
    expect((await buildSnapshot(store, good.env)).values.GEMINI_API_KEY).toBe(GEM_OLD)
    expect(store.rows.find((r) => r.version === 2)!.status).toBe('failed')

    const both = depsFor(store, {}, fakeFetch([GEM_OLD, GEM_NEW]).f)
    expect(await updateKey(both, { key: 'GEMINI_API_KEY', value: GEM_NEW, activate: 'after_test' })).toMatchObject({ ok: true, activated: true, version: 3 })
    expect(currentSnapshot()).toBeNull() // cache invalidated on activation
    expect((await buildSnapshot(store, both.env)).values.GEMINI_API_KEY).toBe(GEM_NEW)

    const v1 = store.rows.find((r) => r.version === 1)!
    expect(v1.status).toBe('retired')
    expect(await activateVersion(both, { key: 'GEMINI_API_KEY', versionId: v1.id })).toMatchObject({ ok: true, version: 1 })
    expect((await buildSnapshot(store, both.env)).values.GEMINI_API_KEY).toBe(GEM_OLD)
    expect(store.auditRows.map((a) => a.action)).toEqual(expect.arrayContaining(['add', 'stage', 'rotate', 'rollback']))
  })

  it('requires typed confirmation to remove, and explains what stops working', async () => {
    const store = new MemoryConfigStore()
    const deps = depsFor(store)
    await updateKey(deps, { key: 'GEMINI_API_KEY', value: GEM_NEW, activate: 'now' })
    await expect(removeKey(deps, { key: 'GEMINI_API_KEY', confirm: 'yes' })).rejects.toMatchObject({ code: 'confirmation_required' })
    const out = await removeKey(deps, { key: 'GEMINI_API_KEY', confirm: 'GEMINI_API_KEY' })
    expect(out.fallback).toBe('unset')
    expect(out.message).toMatch(/Genius chat/)
    expect((await buildSnapshot(store, deps.env)).values).toEqual({})
  })

  it('does not activate an unknown model without a live check', async () => {
    const deps = depsFor(new MemoryConfigStore(), { GEMINI_API_KEY: GEM_NEW })
    await expect(updateKey(deps, { key: 'GEMINI_MODEL', value: 'gemini-does-not-exist', activate: 'now' })).rejects.toMatchObject({ code: 'model_unverified' })
    expect(await updateKey(deps, { key: 'GEMINI_MODEL', value: 'gemini-does-not-exist', activate: 'after_test' })).toMatchObject({ ok: false, activated: false })
    expect(await updateKey(deps, { key: 'GEMINI_MODEL', value: 'gemini-3.5-flash', activate: 'after_test' })).toMatchObject({ ok: true, activated: true })
  })

  it('needs the encryption key before anything is stored', async () => {
    const store = new MemoryConfigStore()
    await expect(updateKey({ store, env: {}, actor }, { key: 'WHOP_COMPANY_ID', value: 'biz_test1234', activate: 'now' })).rejects.toMatchObject({ code: 'setup_required' })
    expect(store.rows).toHaveLength(0)
  })
})

describe('sealing', () => {
  it('uses a fresh nonce, binds the key name and names the root key', async () => {
    const ring = (await keyringFromEnv({ INTEGRATIONS_ENCRYPTION_KEY: ENC }))!
    const a = await sealConfigValue(ring, 'GEMINI_API_KEY', GEM_NEW)
    const b = await sealConfigValue(ring, 'GEMINI_API_KEY', GEM_NEW)
    expect(a.sealed).not.toBe(b.sealed)
    expect(a.sealed).not.toContain(GEM_NEW)
    expect(await openConfigValue(ring, 'GEMINI_API_KEY', a.sealed)).toBe(GEM_NEW)
    await expect(openConfigValue(ring, 'CRM_WHOP_API_KEY', a.sealed)).rejects.toBeInstanceOf(ConfigCryptoError)
    const rotated = (await keyringFromEnv({ INTEGRATIONS_ENCRYPTION_KEY: 'another-placeholder-root-key-0123456789', INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS: ENC }))!
    expect(await openConfigValue(rotated, 'GEMINI_API_KEY', a.sealed)).toBe(GEM_NEW)
    expect(await keyringFromEnv({ INTEGRATIONS_ENCRYPTION_KEY: 'short' })).toBeNull()
  })
})
