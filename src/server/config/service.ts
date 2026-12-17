import type { ServerEnv } from '#/genius/server/env'
import { KNOWN_MODELS } from '#/genius/ai/models'
import { parseDotenv } from './dotenv'
import { fingerprintValue, keyringFromEnv, openConfigValue, sealConfigValue, type Keyring } from './crypto'
import { CONFIG_REGISTRY, GROUP_LABELS, getKeyDef, refusalReason, validateValue, type ConfigKeyDef } from './registry'
import { invalidateRuntimeConfig, resolveKey, type Source } from './runtime'
import { ConfigStoreError, type ApplyItem, type ConfigStore, type VersionRow } from './store'
import { testGeminiKey, testGeminiModel, testWebhookSecret, testWhopApi, type TestResult } from './testers'

/**
 * Owner configuration operations. Callers (api.ts) have already verified the owner. Plaintext values exist only inside these
 * functions: they are sealed before storage, and nothing returned here contains a secret value (non-secret values such as a
 * company id or model name are returned so the owner can read them).
 */
export interface ConfigDeps {
  store: ConfigStore
  /** raw deployment bindings (no owner overlay) */
  env: ServerEnv
  actor: { id: string; email: string | null }
  fetch?: typeof fetch
}

export type ActivateMode = 'after_test' | 'now' | 'never'

export class ConfigError extends Error {
  constructor(public status: number, public code: string, message: string, public extra: Record<string, unknown> = {}) {
    super(message)
  }
}

const HIDDEN = 'Configured — value hidden'
const isTestable = (d: ConfigKeyDef) => !!d.test
const KNOWN_MODEL_IDS = new Set(Object.keys(KNOWN_MODELS))

async function ringOrThrow(env: ServerEnv): Promise<Keyring> {
  const ring = await keyringFromEnv(env)
  if (!ring) throw new ConfigError(503, 'setup_required', 'Set INTEGRATIONS_ENCRYPTION_KEY (32+ characters) as a deployment secret before saving settings here.', { missing: ['INTEGRATIONS_ENCRYPTION_KEY'] })
  return ring
}

function storeError(e: unknown): never {
  if (e instanceof ConfigStoreError) {
    if (e.reason === 'version_conflict') throw new ConfigError(409, 'version_conflict', `${e.key ?? 'A setting'} was changed by someone else since you loaded this page. Reload and try again.`, { key: e.key })
    if (e.reason === 'unavailable') throw new ConfigError(503, 'not_migrated', 'The runtime configuration tables are missing. Apply supabase/migrations/0400_owner_runtime_config.sql.')
    if (e.reason === 'not_activatable' || e.reason === 'not_discardable' || e.reason === 'nothing_active') throw new ConfigError(409, e.reason, 'That version can no longer be changed. Reload and try again.', { key: e.key })
    throw new ConfigError(500, 'store_failed', 'The configuration could not be saved. Nothing was changed.')
  }
  throw e
}

interface Loaded {
  rows: VersionRow[]
  active: Map<string, VersionRow>
  owner: Map<string, string>
  unreadable: Map<string, string>
}

/** All versions, the active one per key and the decrypted active values (kept server-side). */
async function load(deps: ConfigDeps): Promise<Loaded> {
  const rows = await deps.store.versions().catch(storeError)
  const ring = await keyringFromEnv(deps.env)
  const active = new Map<string, VersionRow>()
  const owner = new Map<string, string>()
  const unreadable = new Map<string, string>()
  for (const r of rows) if (r.status === 'active') active.set(r.config_key, r)
  for (const [k, r] of active) {
    if (getKeyDef(k)?.management !== 'dynamic' || !r.value_enc) continue
    if (!ring) {
      unreadable.set(k, 'INTEGRATIONS_ENCRYPTION_KEY is not set')
      continue
    }
    try {
      owner.set(k, await openConfigValue(ring, k, r.value_enc))
    } catch {
      unreadable.set(k, 'could not be decrypted with the current encryption key')
    }
  }
  return { rows, active, owner, unreadable }
}

/** The value the app would use for a key right now (owner > deployment, following fallbacks such as WHOP_API_KEY). */
function effective(key: string, l: Pick<Loaded, 'owner'>, env: ServerEnv, overrides: Record<string, string> = {}): string | undefined {
  if (overrides[key]) return overrides[key]
  const def = getKeyDef(key)
  if (!def) return undefined
  const own = resolveKey(def, l.owner.get(key), env).value
  if (own) return own
  for (const f of def.fallbackTo ?? []) {
    const v = effective(f, l, env, overrides)
    if (v) return v
  }
  return undefined
}

// ---------------------------------------------------------------------------------------------------------------- tests

/** Runs the check for `key` with `candidate` in place of its current value (other keys keep their effective values). */
async function runTest(deps: ConfigDeps, l: Loaded, key: string, candidate: string | undefined, overrides: Record<string, string> = {}): Promise<TestResult> {
  const def = getKeyDef(key)
  if (!def) return { ok: false, message: `${key} is not a known setting.` }
  const f = deps.fetch ?? fetch
  const ov = candidate ? { ...overrides, [key]: candidate } : overrides
  const val = (k: string) => effective(k, l, deps.env, ov)
  switch (def.test ?? (key === 'WHOP_API_KEY' ? 'whop_api' : undefined)) {
    case 'gemini':
      return testGeminiKey(val('GEMINI_API_KEY') ?? '', f)
    case 'model': {
      const models = (val(key) ?? '').split(',').map((x) => x.trim()).filter(Boolean)
      if (!models.length) return { ok: true, message: 'Not set: the built-in default model is used.' }
      for (const m of models) {
        const r = await testGeminiModel(val('GEMINI_API_KEY') ?? '', m, f)
        if (!r.ok) return { ok: false, message: r.message.charAt(0).toUpperCase() + r.message.slice(1) }
      }
      return { ok: true, message: models.length > 1 ? `All ${models.length} models are available.` : `${models[0]} is available.` }
    }
    case 'whop_api':
      return testWhopApi((key === 'WHOP_API_KEY' ? deps.env.WHOP_API_KEY?.trim() : val('CRM_WHOP_API_KEY')) ?? '', val('CRM_WHOP_COMPANY_ID') ?? val('WHOP_COMPANY_ID'), f)
    case 'whop_webhook':
      return testWebhookSecret(val(key) ?? '')
    default: {
      const v = val(key)
      return v ? { ok: true, message: 'The value is valid. This setting has no connectivity test.' } : { ok: false, message: 'Not configured.' }
    }
  }
}

/** Model ids the code already knows can be activated without a live check; anything else must pass one. */
function needsLiveModelCheck(def: ConfigKeyDef, value: string) {
  return def.test === 'model' && value.split(',').some((m) => !KNOWN_MODEL_IDS.has(m.trim()))
}

export async function testKey(deps: ConfigDeps, input: { key: string; value?: string; versionId?: string }): Promise<{ ok: boolean; key: string; test: TestResult; target: 'candidate' | 'version' | 'effective' }> {
  const def = getKeyDef(input.key)
  if (!def) throw new ConfigError(400, 'unknown_key', `${input.key} is not a setting Zedue uses.`)
  const l = await load(deps)
  let candidate: string | undefined
  let target: 'candidate' | 'version' | 'effective' = 'effective'
  if (input.value !== undefined) {
    const v = validateValue(input.key, input.value)
    if (!v.ok) throw new ConfigError(400, 'invalid_value', `${input.key}: ${v.error} This was rejected by Zedue's own format check before anything was sent to the provider.`, { key: input.key, source: 'local_validation' })
    candidate = v.value
    target = 'candidate'
  } else if (input.versionId) {
    const row = l.rows.find((r) => r.id === input.versionId && r.config_key === input.key)
    if (!row?.value_enc) throw new ConfigError(404, 'not_found', 'That version does not exist or was discarded.')
    candidate = await openConfigValue(await ringOrThrow(deps.env), input.key, row.value_enc).catch(() => {
      throw new ConfigError(409, 'unreadable', 'That version cannot be decrypted with the current encryption key.')
    })
    target = 'version'
  }
  const test = await runTest(deps, l, input.key, candidate)
  const recordOn = target === 'version' ? input.versionId : target === 'effective' && l.owner.has(input.key) ? l.active.get(input.key)?.id : undefined
  if (recordOn) await deps.store.recordTest(recordOn, test.ok, test.message).catch(storeError)
  await deps.store.audit({ actorId: deps.actor.id, actorEmail: deps.actor.email, action: 'test', key: input.key, outcome: test.ok ? 'ok' : 'failed', detail: { target, message: test.message } })
  return { ok: test.ok, key: input.key, test, target }
}

// ---------------------------------------------------------------------------------------------------------------- update

export interface UpdateInput {
  key: string
  value: string
  activate: ActivateMode
  /** id of the active version the owner saw ('' for none) */
  expectedActive?: string
  note?: string
}
export interface UpdateOutput {
  ok: boolean
  key: string
  version: number | null
  versionId: string | null
  activated: boolean
  test?: TestResult
  message: string
}

export async function updateKey(deps: ConfigDeps, input: UpdateInput): Promise<UpdateOutput> {
  const refusal = refusalReason(input.key)
  if (refusal) {
    await deps.store.audit({ actorId: deps.actor.id, actorEmail: deps.actor.email, action: 'update', key: getKeyDef(input.key) ? input.key : null, outcome: 'rejected', detail: { reason: 'not_editable' } })
    throw new ConfigError(400, 'not_editable', refusal, { key: input.key })
  }
  const def = getKeyDef(input.key)!
  const v = validateValue(input.key, input.value)
  if (!v.ok) throw new ConfigError(400, 'invalid_value', `${input.key}: ${v.error} This was rejected by Zedue's own format check before anything was sent to the provider.`, { key: input.key, source: 'local_validation' })
  if (input.activate === 'now' && needsLiveModelCheck(def, v.value)) throw new ConfigError(400, 'model_unverified', `${v.value} is not a model Zedue knows. Use "Test and activate" so the provider can confirm it first.`, { key: input.key })

  const ring = await ringOrThrow(deps.env)
  const l = await load(deps)
  const current = l.active.get(input.key)
  const expected = input.expectedActive ?? current?.id ?? ''
  const { sealed, keyId } = await sealConfigValue(ring, input.key, v.value)
  const fp = await fingerprintValue(ring, input.key, v.value)
  const base: ApplyItem = { key: input.key, op: 'set', expected_active: expected, value_enc: sealed, enc_key_id: keyId, fingerprint: fp, is_secret: def.secret, ...(input.note ? { note: input.note } : {}) }
  const batchId = crypto.randomUUID()
  const apply = (action: string, items: ApplyItem[]) => deps.store.apply({ actorId: deps.actor.id, actorEmail: deps.actor.email, action, batchId, items }).catch(storeError)

  // immediate activation (owner's explicit choice) or a setting with no connectivity test: one atomic set
  if (input.activate === 'now' || (input.activate === 'after_test' && !isTestable(def))) {
    const [r] = await apply(current ? 'replace' : 'add', [base])
    invalidateRuntimeConfig()
    return { ok: true, key: input.key, version: r?.version ?? null, versionId: r?.id ?? null, activated: true, message: `${input.key} saved and active${isTestable(def) ? ' (not tested)' : ''}. New requests use it now.` }
  }

  // stage → test → activate only when the test passes; the previous version stays active until then
  const [staged] = await apply('stage', [{ ...base, op: 'stage' }])
  if (!staged?.id) throw new ConfigError(500, 'store_failed', 'The configuration could not be saved. Nothing was changed.')
  if (input.activate === 'never') {
    return { ok: true, key: input.key, version: staged.version, versionId: staged.id, activated: false, message: `${input.key} saved as pending version ${staged.version}. The current value stays active until you activate it.` }
  }
  const test = await runTest(deps, l, input.key, v.value)
  await deps.store.recordTest(staged.id, test.ok, test.message).catch(storeError)
  if (!test.ok) {
    await deps.store.audit({ actorId: deps.actor.id, actorEmail: deps.actor.email, action: 'rotate', key: input.key, version: staged.version, batchId, outcome: 'failed', detail: { message: test.message } })
    return { ok: false, key: input.key, version: staged.version, versionId: staged.id, activated: false, test, message: `The test failed, so version ${staged.version} was not activated. ${current ? 'The previous value is still active.' : ''}`.trim() }
  }
  const [act] = await apply(current ? 'rotate' : 'add', [{ key: input.key, op: 'activate', version_id: staged.id, expected_active: expected, fingerprint: fp, test_ok: true }])
  invalidateRuntimeConfig()
  return { ok: true, key: input.key, version: act?.version ?? staged.version, versionId: staged.id, activated: true, test, message: `${input.key} tested and activated (version ${staged.version}). New requests use it now.` }
}

// ---------------------------------------------------------------------------------------------------------------- bulk

export interface BulkItemResult {
  key: string
  line: number
  action: 'add' | 'replace' | 'unchanged' | 'error'
  secret: boolean
  /** non-secret values are echoed so the owner can check them; secrets never are */
  preview?: string
  error?: string
  test?: TestResult
}
export interface BulkOutput {
  ok: boolean
  dryRun: boolean
  applied: boolean
  items: BulkItemResult[]
  errors: { line: number; key?: string; error: string }[]
  message: string
}

export async function bulkUpdate(deps: ConfigDeps, input: { text: string; dryRun: boolean; activate: Exclude<ActivateMode, 'never'>; expected?: Partial<Record<string, string>> }): Promise<BulkOutput> {
  const parsed = parseDotenv(input.text)
  const errors = [...parsed.errors]
  const ring = await ringOrThrow(deps.env)
  const l = await load(deps)
  const items: BulkItemResult[] = []
  const values: Record<string, string> = {}

  for (const e of parsed.entries) {
    const def = getKeyDef(e.key)
    const secret = def?.secret ?? true
    const refusal = refusalReason(e.key)
    if (refusal) {
      items.push({ key: e.key, line: e.line, action: 'error', secret, error: refusal })
      continue
    }
    const v = validateValue(e.key, e.value)
    if (!v.ok) {
      items.push({ key: e.key, line: e.line, action: 'error', secret, error: v.error })
      continue
    }
    if (input.activate === 'now' && needsLiveModelCheck(def!, v.value)) {
      items.push({ key: e.key, line: e.line, action: 'error', secret, error: 'Unknown model: import with "test before activating" so the provider can confirm it.' })
      continue
    }
    const unchanged = l.owner.get(e.key) === v.value
    values[e.key] = v.value
    items.push({ key: e.key, line: e.line, action: unchanged ? 'unchanged' : l.active.has(e.key) ? 'replace' : 'add', secret, ...(secret ? {} : { preview: v.value }) })
  }
  if (!parsed.entries.length && !errors.length) errors.push({ line: 0, error: 'Nothing to import: paste KEY=value lines.' })

  const invalid = errors.length > 0 || items.some((i) => i.action === 'error')
  const changes = items.filter((i) => i.action === 'add' || i.action === 'replace')
  const audit = (outcome: 'ok' | 'failed' | 'rejected', detail: Record<string, unknown>) => deps.store.audit({ actorId: deps.actor.id, actorEmail: deps.actor.email, action: 'bulk_update', outcome, detail })

  if (invalid) {
    if (!input.dryRun) await audit('rejected', { keys: items.map((i) => i.key), errors: items.filter((i) => i.error).length + errors.length })
    return { ok: false, dryRun: input.dryRun, applied: false, items, errors, message: 'Fix the highlighted lines. Nothing was changed.' }
  }
  if (input.dryRun) return { ok: true, dryRun: true, applied: false, items, errors, message: changes.length ? `${changes.length} setting${changes.length === 1 ? '' : 's'} will change.` : 'Every value already matches. Nothing to change.' }
  if (!changes.length) return { ok: true, dryRun: false, applied: false, items, errors, message: 'Every value already matches. Nothing was changed.' }

  // test every changed, testable key against the candidate set (a new API key is checked with a new company id, and so on)
  if (input.activate === 'after_test') {
    const candidate = Object.fromEntries(changes.map((c) => [c.key, values[c.key]!]))
    for (const c of changes) {
      if (!isTestable(getKeyDef(c.key)!)) continue
      c.test = await runTest(deps, l, c.key, values[c.key], candidate)
    }
    const failed = changes.filter((c) => c.test && !c.test.ok)
    if (failed.length) {
      await audit('failed', { keys: changes.map((c) => c.key), failed: failed.map((c) => c.key) })
      return { ok: false, dryRun: false, applied: false, items, errors, message: `${failed.map((c) => c.key).join(', ')} failed ${failed.length === 1 ? 'its test' : 'their tests'}. Nothing was changed; the previous configuration is still active.` }
    }
  }

  const batch: ApplyItem[] = []
  for (const c of changes) {
    const { sealed, keyId } = await sealConfigValue(ring, c.key, values[c.key]!)
    batch.push({ key: c.key, op: 'set', expected_active: input.expected?.[c.key] ?? l.active.get(c.key)?.id ?? '', value_enc: sealed, enc_key_id: keyId, fingerprint: await fingerprintValue(ring, c.key, values[c.key]!), is_secret: getKeyDef(c.key)!.secret, ...(c.test ? { test_ok: c.test.ok, test_message: c.test.message } : {}) })
  }
  try {
    await deps.store.apply({ actorId: deps.actor.id, actorEmail: deps.actor.email, action: 'bulk_update', batchId: crypto.randomUUID(), items: batch })
  } catch (e) {
    await audit('failed', { keys: changes.map((c) => c.key), reason: e instanceof ConfigStoreError ? e.reason : 'failed' })
    storeError(e)
  }
  invalidateRuntimeConfig()
  return { ok: true, dryRun: false, applied: true, items, errors, message: `${changes.length} setting${changes.length === 1 ? '' : 's'} updated together. New requests use them now.` }
}

// ---------------------------------------------------------------------------------------------------------------- activate / rollback / remove

export async function activateVersion(deps: ConfigDeps, input: { key: string; versionId: string; expectedActive?: string; force?: boolean }): Promise<{ ok: boolean; key: string; version: number | null; test?: TestResult; message: string }> {
  const refusal = refusalReason(input.key)
  if (refusal) throw new ConfigError(400, 'not_editable', refusal, { key: input.key })
  const def = getKeyDef(input.key)!
  const l = await load(deps)
  const row = l.rows.find((r) => r.id === input.versionId && r.config_key === input.key)
  if (!row || !row.value_enc || !['pending', 'retired', 'failed'].includes(row.status)) throw new ConfigError(404, 'not_found', 'That version cannot be activated (it is active already, or was discarded).')
  const ring = await ringOrThrow(deps.env)
  const value = await openConfigValue(ring, input.key, row.value_enc).catch(() => {
    throw new ConfigError(409, 'unreadable', 'That version cannot be decrypted with the current encryption key.')
  })
  let test: TestResult | undefined
  if (isTestable(def) && !(input.force && !needsLiveModelCheck(def, value))) {
    test = await runTest(deps, l, input.key, value)
    await deps.store.recordTest(row.id, test.ok, test.message).catch(storeError)
    if (!test.ok) return { ok: false, key: input.key, version: row.version, test, message: `Version ${row.version} failed its test and was not activated.` }
  }
  const action = row.status === 'retired' ? 'rollback' : 'activate'
  await deps.store.apply({ actorId: deps.actor.id, actorEmail: deps.actor.email, action, batchId: crypto.randomUUID(), items: [{ key: input.key, op: 'activate', version_id: row.id, expected_active: input.expectedActive ?? l.active.get(input.key)?.id ?? '', fingerprint: row.fingerprint ?? undefined, ...(test ? { test_ok: test.ok } : {}) }] }).catch(storeError)
  invalidateRuntimeConfig()
  return { ok: true, key: input.key, version: row.version, test, message: `${input.key} version ${row.version} is active${action === 'rollback' ? ' again' : ''}. New requests use it now.` }
}

export async function removeKey(deps: ConfigDeps, input: { key: string; confirm: string; expectedActive?: string }): Promise<{ ok: boolean; key: string; fallback: Source; dependents: string[]; message: string }> {
  const refusal = refusalReason(input.key)
  if (refusal) throw new ConfigError(400, 'not_editable', refusal, { key: input.key })
  if (input.confirm !== input.key) throw new ConfigError(400, 'confirmation_required', `Type ${input.key} to confirm the removal.`, { key: input.key })
  const def = getKeyDef(input.key)!
  const l = await load(deps)
  const cur = l.active.get(input.key)
  if (!cur) throw new ConfigError(404, 'not_found', `${input.key} has no owner-managed value. A deployment value can only be changed where it is set (whop apps secrets).`)
  await deps.store.apply({ actorId: deps.actor.id, actorEmail: deps.actor.email, action: 'remove', batchId: crypto.randomUUID(), items: [{ key: input.key, op: 'deactivate', expected_active: input.expectedActive ?? cur.id }] }).catch(storeError)
  invalidateRuntimeConfig()
  const fallback = resolveKey(def, undefined, deps.env).source
  const after = fallback === 'unset' ? (def.fallbackTo ?? []).find((f) => effective(f, { owner: l.owner }, deps.env)) : undefined
  const consequence = fallback !== 'unset' ? 'The deployment value is used from now on.' : after ? `${after} is used from now on.` : def.dependents.length ? `Now unset: ${def.dependents.join(', ')} will stop working until a value is added.` : 'Now unset: the built-in default applies.'
  return { ok: true, key: input.key, fallback, dependents: def.dependents, message: `${input.key} owner value removed (kept as a retired version for rollback). ${consequence}` }
}

export async function discardVersion(deps: ConfigDeps, input: { key: string; versionId: string }): Promise<{ ok: boolean; message: string }> {
  if (refusalReason(input.key)) throw new ConfigError(400, 'not_editable', refusalReason(input.key)!, { key: input.key })
  await deps.store.apply({ actorId: deps.actor.id, actorEmail: deps.actor.email, action: 'discard', batchId: crypto.randomUUID(), items: [{ key: input.key, op: 'discard', version_id: input.versionId }] }).catch(storeError)
  return { ok: true, message: 'Version discarded and its encrypted value erased.' }
}

// ---------------------------------------------------------------------------------------------------------------- list / status

export interface VersionInfo {
  id: string
  version: number
  status: VersionRow['status']
  fingerprint: string | null
  createdAt: string
  activatedAt: string | null
  retiredAt: string | null
  test: { ok: boolean; message: string | null; at: string | null } | null
  canActivate: boolean
}
export interface KeyStatus {
  key: string
  label: string
  description: string
  group: ConfigKeyDef['group']
  groupLabel: string
  secret: boolean
  required: boolean
  requiredFor?: string
  management: ConfigKeyDef['management']
  editable: boolean
  testable: boolean
  source: Source
  configured: boolean
  /** "Configured — value hidden" for secrets; the value for non-secrets; null when unset */
  display: string | null
  usingFallback?: string
  deploymentSet: boolean
  activeVersionId: string | null
  activeVersion: number | null
  updatedAt: string | null
  lastTest: { ok: boolean; message: string | null; at: string | null } | null
  unreadable?: string
  dependents: string[]
  note?: string
  versions: VersionInfo[]
}

const testOf = (r: VersionRow | undefined) => (r && r.test_ok !== null ? { ok: r.test_ok, message: r.test_message, at: r.tested_at } : null)

export async function listConfig(deps: ConfigDeps): Promise<{ keys: KeyStatus[]; groups: Record<string, string>; health: Health }> {
  const l = await load(deps)
  const keys = CONFIG_REGISTRY.map((def): KeyStatus => {
    const r = resolveKey(def, l.owner.get(def.key), deps.env)
    const fallback = !r.value ? (def.fallbackTo ?? []).find((f) => effective(f, l, deps.env)) : undefined
    const versions = l.rows.filter((x) => x.config_key === def.key)
    const active = l.active.get(def.key)
    return {
      key: def.key,
      label: def.label,
      description: def.description,
      group: def.group,
      groupLabel: GROUP_LABELS[def.group],
      secret: def.secret,
      required: def.required,
      ...(def.requiredFor ? { requiredFor: def.requiredFor } : {}),
      management: def.management,
      editable: def.management === 'dynamic',
      testable: !!def.test || def.key === 'WHOP_API_KEY',
      source: r.source,
      configured: !!r.value,
      display: r.value ? (def.secret ? HIDDEN : r.value) : null,
      ...(fallback ? { usingFallback: fallback } : {}),
      deploymentSet: !!deps.env[def.key]?.trim(),
      activeVersionId: active?.id ?? null,
      activeVersion: active?.version ?? null,
      updatedAt: active?.activated_at ?? null,
      lastTest: testOf(active) ?? testOf(versions.find((x) => x.test_ok !== null)),
      ...(l.unreadable.has(def.key) ? { unreadable: l.unreadable.get(def.key) } : {}),
      dependents: def.dependents,
      ...(def.note ? { note: def.note } : {}),
      versions: versions.slice(0, 15).map((x) => ({ id: x.id, version: x.version, status: x.status, fingerprint: x.fingerprint, createdAt: x.created_at, activatedAt: x.activated_at, retiredAt: x.retired_at, test: testOf(x), canActivate: !!x.value_enc && ['pending', 'retired', 'failed'].includes(x.status) })),
    }
  })
  return { keys, groups: GROUP_LABELS, health: await healthFrom(deps, keys) }
}

export interface Health {
  encryptionReady: boolean
  gemini: { configured: boolean; source: Source; activeVersion: number | null; lastTest: KeyStatus['lastTest'] }
  whopApi: { configured: boolean; source: Source | 'fallback'; via: string | null; lastTest: KeyStatus['lastTest'] }
  whopWebhook: { configured: boolean; source: Source; lastTest: KeyStatus['lastTest'] }
  whopCompany: { configured: boolean; value: string | null }
  effectiveVersion: number
  pendingVersions: number
  ownerManagedKeys: number
  missingRequired: string[]
  unreadable: string[]
  deployment: { controlPlane: false; route: string; note: string }
}

async function healthFrom(deps: ConfigDeps, keys: KeyStatus[]): Promise<Health> {
  const k = (name: string) => keys.find((x) => x.key === name)!
  const gem = k('GEMINI_API_KEY')
  const crmKey = k('CRM_WHOP_API_KEY')
  const runtimeKey = k('WHOP_API_KEY')
  const hook = k('WHOP_WEBHOOK_SECRET')
  const company = k('CRM_WHOP_COMPANY_ID').configured ? k('CRM_WHOP_COMPANY_ID') : k('WHOP_COMPANY_ID')
  const versions = keys.flatMap((x) => x.versions)
  return {
    encryptionReady: !!(await keyringFromEnv(deps.env)),
    gemini: { configured: gem.configured, source: gem.source, activeVersion: gem.activeVersion, lastTest: gem.lastTest },
    whopApi: crmKey.configured ? { configured: true, source: crmKey.source, via: 'CRM_WHOP_API_KEY', lastTest: crmKey.lastTest } : { configured: runtimeKey.configured, source: runtimeKey.configured ? 'fallback' : 'unset', via: runtimeKey.configured ? 'WHOP_API_KEY' : null, lastTest: crmKey.lastTest },
    whopWebhook: { configured: hook.configured, source: hook.source, lastTest: hook.lastTest },
    whopCompany: { configured: company.configured, value: company.display },
    effectiveVersion: keys.reduce((n, x) => n + (x.activeVersion ?? 0), 0),
    pendingVersions: versions.filter((v) => v.status === 'pending').length,
    ownerManagedKeys: keys.filter((x) => x.source === 'owner').length,
    missingRequired: keys.filter((x) => x.required && !x.configured && !x.usingFallback).map((x) => x.key),
    unreadable: keys.filter((x) => x.unreadable).map((x) => x.key),
    deployment: {
      controlPlane: false,
      route: 'whop apps secrets (or the app\'s Secrets settings in Whop), then redeploy',
      note: 'Zedue has no supported control-plane access to change Worker bindings. Owner-managed values above apply immediately without a redeploy; platform, bootstrap and deployment values change only where the host sets them.',
    },
  }
}

export async function listAudit(deps: ConfigDeps, o: { limit: number; offset: number; key?: string }) {
  const res = await deps.store.listAudit(o).catch(storeError)
  return { logs: res.rows, total: res.total }
}
