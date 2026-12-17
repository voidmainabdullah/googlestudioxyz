import { z } from 'zod'
import { readBaseServerEnv, type ServerEnv } from '#/genius/server/env'
import type { Ctx } from '#/server/context'
import { ApiError, readJson } from '#/server/http'
import { requireOwner } from '#/server/owner'
import { parseDotenv } from './dotenv'
import { CONFIG_REGISTRY, getKeyDef } from './registry'
import { activateVersion, bulkUpdate, ConfigError, discardVersion, listAudit, listConfig, removeKey, testKey, updateKey, type ConfigDeps } from './service'
import { SupabaseConfigStore, type ConfigStore } from './store'

/**
 * /api/owner/runtime-config/*: owner configuration endpoints. Every request: owner role verified server-side, then (for writes) a
 * same-origin check, a per-owner rate limit, strict body schemas and an allowlist of key names. Secret values are write-only: no
 * response contains one, and a final scrub replaces any submitted secret that would appear in a response. Request bodies are never
 * logged.
 */
const KEY_NAMES = CONFIG_REGISTRY.map((d) => d.key) as [string, ...string[]]
const Key = z.enum(KEY_NAMES)
const VersionId = z.string().uuid()
const Expected = z.union([z.string().uuid(), z.literal('')]).optional()
const Value = z.string().min(1).max(4096)

const TestBody = z.strictObject({ key: Key, value: Value.optional(), versionId: VersionId.optional() })
const UpdateBody = z.strictObject({ key: Key, value: Value, activate: z.enum(['after_test', 'now', 'never']).default('after_test'), expectedActive: Expected, note: z.string().trim().max(200).optional() })
const BulkBody = z.strictObject({ text: z.string().max(32_000), dryRun: z.boolean(), activate: z.enum(['after_test', 'now']).default('after_test'), expected: z.partialRecord(Key, z.union([z.string().uuid(), z.literal('')])).optional() })
const ActivateBody = z.strictObject({ key: Key, versionId: VersionId, expectedActive: Expected, force: z.boolean().optional() })
const DiscardBody = z.strictObject({ key: Key, versionId: VersionId })
const RemoveBody = z.strictObject({ confirm: z.string().max(80), expectedActive: Expected })

// ---- rate limiting (per isolate, per owner): a fixed window is enough to stop a runaway client or a brute-force loop
const WINDOW_MS = 60_000
const LIMITS = { read: 120, write: 20, test: 15 } as const
const hits = new Map<string, number[]>()
export function rateLimit(userId: string, kind: keyof typeof LIMITS, now = Date.now()): void {
  const k = `${kind}:${userId}`
  const recent = (hits.get(k) ?? []).filter((t) => now - t < WINDOW_MS)
  if (recent.length >= LIMITS[kind]) {
    hits.set(k, recent)
    throw new ApiError(429, 'rate_limited', 'Too many configuration requests. Wait a minute and try again.', { retryAfter: Math.ceil((WINDOW_MS - (now - recent[0]!)) / 1000) })
  }
  recent.push(now)
  hits.set(k, recent)
}
export const resetConfigRateLimits = () => hits.clear()

/** Browsers send Origin on every cross-origin write; refuse one that is not this site. Non-browser callers still need the owner's token. */
export function checkOrigin(request: Request, env: ServerEnv): void {
  const origin = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')
  if (site && site !== 'same-origin' && site !== 'none') throw new ApiError(403, 'bad_origin', 'Configuration changes must come from this site.')
  if (!origin) return
  const allowed = new Set<string>()
  const u = new URL(request.url)
  allowed.add(u.origin)
  const fwdHost = request.headers.get('x-forwarded-host')
  if (fwdHost) allowed.add(`${request.headers.get('x-forwarded-proto') ?? 'https'}://${fwdHost}`)
  const siteUrl = env.SITE_URL?.trim().replace(/\/+$/, '')
  if (siteUrl) allowed.add(siteUrl)
  if (!allowed.has(origin)) throw new ApiError(403, 'bad_origin', 'Configuration changes must come from this site.')
}

/** Step-up: high-risk changes need a sign-in within the last 12 hours (Supabase `amr` timestamps in the verified access token). */
const STEP_UP_SECONDS = 12 * 3600
export function requireRecentSignIn(token: string, now = Date.now()): void {
  let latest: number | undefined
  try {
    const payload = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { amr?: { timestamp?: number }[] }
    const ts = (payload.amr ?? []).map((a) => Number(a.timestamp)).filter(Number.isFinite)
    latest = ts.length ? Math.max(...ts) : undefined
  } catch {
    return
  }
  if (latest !== undefined && now / 1000 - latest > STEP_UP_SECONDS) throw new ApiError(401, 'reauth_required', 'For this change, sign out and sign in again first (your last sign-in was more than 12 hours ago).')
}

/** Replaces any submitted secret that would appear in a response (defence in depth; the service never returns one). */
export function scrub<T>(out: T, secrets: string[]): T {
  const live = secrets.filter((s) => s && s.length >= 6)
  if (!live.length) return out
  let text = JSON.stringify(out)
  let hit = false
  for (const s of live) {
    const enc = JSON.stringify(s).slice(1, -1)
    if (text.includes(enc)) {
      hit = true
      text = text.split(enc).join('[redacted]')
    }
  }
  if (hit) console.error('[runtime-config] a secret value was about to be returned and was redacted')
  return hit ? (JSON.parse(text) as T) : out
}

export interface ConfigApiOptions {
  store?: ConfigStore
  env?: ServerEnv
  fetch?: typeof fetch
}

const toApi = (e: unknown): never => {
  if (e instanceof ConfigError) throw new ApiError(e.status, e.code, e.message, e.extra)
  throw e
}

export async function handleOwnerConfig(ctx: Ctx, method: string, sub: string, request: Request, opts: ConfigApiOptions = {}): Promise<unknown> {
  await requireOwner(ctx)
  const env = opts.env ?? readBaseServerEnv()
  const deps: ConfigDeps = { store: opts.store ?? new SupabaseConfigStore(ctx.admin), env, actor: { id: ctx.userId, email: ctx.email ?? null }, fetch: opts.fetch }
  const m = method.toUpperCase()
  if (m !== 'GET') checkOrigin(request, env)
  const url = new URL(request.url)
  const secrets: string[] = []
  const done = <T>(out: T) => scrub(out, secrets)

  try {
    if (m === 'GET' && sub === '') {
      rateLimit(ctx.userId, 'read')
      return { ok: true, ...(await listConfig(deps)) }
    }
    if (m === 'GET' && sub === 'status') {
      rateLimit(ctx.userId, 'read')
      return { ok: true, health: (await listConfig(deps)).health }
    }
    if (m === 'GET' && sub === 'audit') {
      rateLimit(ctx.userId, 'read')
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 100)
      const offset = Math.min(Math.max(Number(url.searchParams.get('offset')) || 0, 0), 1_000_000)
      const key = url.searchParams.get('key') ?? ''
      if (key && !Key.safeParse(key).success) throw new ApiError(400, 'validation_failed', 'Unknown setting.')
      return { ok: true, ...(await listAudit(deps, { limit, offset, ...(key ? { key } : {}) })) }
    }
    if (m === 'POST' && sub === 'test') {
      rateLimit(ctx.userId, 'test')
      const b = await readJson(request, (v) => TestBody.parse(v))
      if (b.value) secrets.push(b.value)
      return done(await testKey(deps, b))
    }
    if (m === 'POST' && (sub === 'update' || sub === 'rotate')) {
      rateLimit(ctx.userId, 'write')
      const b = await readJson(request, (v) => UpdateBody.parse(v))
      secrets.push(b.value)
      return done(await updateKey(deps, { ...b, activate: sub === 'rotate' && b.activate === 'now' ? 'after_test' : b.activate }))
    }
    if (m === 'POST' && sub === 'bulk') {
      rateLimit(ctx.userId, 'write')
      const b = await readJson(request, (v) => BulkBody.parse(v))
      if (!b.dryRun && parseDotenv(b.text).entries.some((e) => getKeyDef(e.key)?.secret)) requireRecentSignIn(ctx.token)
      for (const line of b.text.split(/\r?\n/)) {
        const i = line.indexOf('=')
        if (i > 0) secrets.push(line.slice(i + 1).trim().replace(/^["']|["']$/g, ''))
      }
      return done(await bulkUpdate(deps, b))
    }
    if (m === 'POST' && (sub === 'activate' || sub === 'rollback')) {
      rateLimit(ctx.userId, 'write')
      const b = await readJson(request, (v) => ActivateBody.parse(v))
      if (sub === 'rollback') requireRecentSignIn(ctx.token)
      return await activateVersion(deps, b)
    }
    if (m === 'POST' && sub === 'discard') {
      rateLimit(ctx.userId, 'write')
      return await discardVersion(deps, await readJson(request, (v) => DiscardBody.parse(v)))
    }
    if (m === 'DELETE' && sub.startsWith('key/')) {
      rateLimit(ctx.userId, 'write')
      const key = Key.safeParse(sub.slice(4))
      if (!key.success) throw new ApiError(400, 'validation_failed', 'Unknown setting.')
      const b = await readJson(request, (v) => RemoveBody.parse(v))
      requireRecentSignIn(ctx.token)
      return await removeKey(deps, { key: key.data, ...b })
    }
  } catch (e) {
    toApi(e)
  }
  throw new ApiError(404, 'not_found', 'Unknown owner endpoint.')
}
