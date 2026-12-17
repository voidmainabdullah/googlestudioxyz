import { useMemo, useState } from 'react'
import { Button } from '#/components/ui/Button'
import { Field, Input } from '#/components/ui/controls'
import { Badge, Card, EmptyState, Notice, Segmented } from '#/components/ui/misc'
import { errorMessage } from '#/lib/api'
import { Loadable, useApiData } from '#/lib/useApiData'
import { SectionHeader } from '../shared'
import { BulkImport } from './BulkImport'
import { KeyRow } from './KeyRow'
import { AMBER, BLUE, cfgPost, CONFIG_PATH, GREEN, RED, SourceBadge, TestLine, toDotenv, when, type AuditRow, type BulkOutput, type ConfigList, type Health, type KeyStatus } from './shared'

function KeyList({ keys, onChanged, empty = 'No settings in this group.' }: { keys: KeyStatus[]; onChanged: () => void; empty?: string }) {
  if (!keys.length) return <div className="px-4 py-3 text-xs text-muted">{empty}</div>
  return <ul className="divide-y divide-line">{keys.map((k) => <KeyRow key={k.key} k={k} onChanged={onChanged} />)}</ul>
}

function Group({ title, children, actions }: { title: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5"><span className="text-[13px] font-medium">{title}</span>{actions}</div>
      {children}
    </Card>
  )
}

function Stat({ label, value, tone, hint }: { label: string; value: string; tone?: 'ok' | 'bad' | 'warn'; hint?: React.ReactNode }) {
  const color = tone === 'ok' ? GREEN : tone === 'bad' ? RED : tone === 'warn' ? AMBER : undefined
  return (
    <div className="rounded-xl border border-line bg-surface px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-[15px] font-semibold" style={color ? { color } : undefined}>{value}</div>
      {hint && <div className="mt-0.5 text-[11px] text-muted">{hint}</div>}
    </div>
  )
}

const sourceLabel = (s: string) => ({ owner: 'owner-managed', deployment: 'deployment', platform: 'Whop runtime', fallback: 'Whop runtime (fallback)', unset: 'not set' })[s] ?? s

export function EncryptionNotice({ h }: { h: Health }) {
  if (h.encryptionReady) return null
  return <Notice tone="danger">Saving is disabled until <code>INTEGRATIONS_ENCRYPTION_KEY</code> (32+ characters) is set as a deployment secret with <code>whop apps secrets</code>. It encrypts every value stored here.</Notice>
}

// ---------------------------------------------------------------------------------------------------------------- AI

const MODEL_FIELDS = ['GEMINI_MODEL', 'GENIUS_MODEL_FAST', 'GENIUS_MODEL_STRONG', 'GENIUS_MODEL_FALLBACKS', 'GEMINI_TEMPERATURE', 'GEMINI_MAX_OUTPUT_TOKENS', 'GEMINI_TIMEOUT_MS', 'GENIUS_MAX_RETRIES', 'GENIUS_INPUT_TOKEN_BUDGET', 'GENIUS_TIMEOUT_SCALE'] as const

function ModelSettings({ keys, onChanged }: { keys: KeyStatus[]; onChanged: () => void }) {
  const byKey = useMemo(() => new Map(keys.map((k) => [k.key, k])), [keys])
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [out, setOut] = useState<BulkOutput | null>(null)
  const [error, setError] = useState<string | null>(null)
  const changed = Object.fromEntries(Object.entries(draft).filter(([k, v]) => v.trim() !== '' && v.trim() !== (byKey.get(k)?.display ?? '')))
  const save = async () => {
    setBusy(true)
    setError(null)
    setOut(null)
    try {
      const expected = Object.fromEntries(Object.keys(changed).map((k) => [k, byKey.get(k)?.activeVersionId ?? '']))
      const r = await cfgPost<BulkOutput>('bulk', { text: toDotenv(changed), dryRun: false, activate: 'after_test', expected })
      setOut(r)
      if (r.applied) {
        setDraft({})
        onChanged()
      }
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const errFor = (k: string) => out?.items.find((i) => i.key === k && (i.error || (i.test && !i.test.ok)))
  return (
    <Group title="Model configuration" actions={<Button size="sm" variant="primary" icon="Save" disabled={!Object.keys(changed).length || busy} onClick={save}>{busy ? 'Saving…' : `Save model settings${Object.keys(changed).length ? ` (${Object.keys(changed).length})` : ''}`}</Button>}>
      <div className="grid gap-4 p-4 md:grid-cols-2 xl:grid-cols-3">
        {MODEL_FIELDS.map((key) => {
          const k = byKey.get(key)
          if (!k) return null
          const e = errFor(key)
          return (
            <Field key={key} label={k.label} hint={`${key} · ${k.description}`} error={e ? (e.error ?? e.test?.message) : undefined}>
              <div className="flex items-center gap-2">
                <Input aria-label={k.label} spellCheck={false} value={draft[key] ?? k.display ?? ''} placeholder="Default" onChange={(ev) => setDraft((d) => ({ ...d, [key]: ev.target.value }))} />
                <SourceBadge k={k} />
              </div>
            </Field>
          )
        })}
      </div>
      <div className="space-y-2 px-4 pb-4">
        <p className="text-xs text-muted">Models are checked against the Gemini API before they become active; numbers are range-checked. Saving never touches the API key. To clear a setting, use Remove on it under Environment variables.</p>
        {error && <Notice tone="danger">{error}</Notice>}
        {out && <Notice tone={out.ok ? 'success' : 'danger'}>{out.message}</Notice>}
      </div>
    </Group>
  )
}

export function AiPanel({ data, onChanged }: { data: ConfigList; onChanged: () => void }) {
  const h = data.health
  const gem = data.keys.filter((k) => k.group === 'gemini')
  return (
    <div className="grid gap-4">
      <EncryptionNotice h={h} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Gemini API key" value={h.gemini.configured ? 'Configured' : 'Missing'} tone={h.gemini.configured ? 'ok' : 'bad'} hint={`Source: ${sourceLabel(h.gemini.source)}`} />
        <Stat label="Active key version" value={h.gemini.activeVersion ? `v${h.gemini.activeVersion}` : h.gemini.configured ? 'Deployment' : '—'} />
        <Stat label="Last connection test" value={h.gemini.lastTest ? (h.gemini.lastTest.ok ? 'Passed' : 'Failed') : 'Never'} tone={h.gemini.lastTest ? (h.gemini.lastTest.ok ? 'ok' : 'bad') : undefined} hint={h.gemini.lastTest?.at ? when(h.gemini.lastTest.at) : undefined} />
        <Stat label="Provider" value="Google Gemini" hint={`Chat model: ${data.keys.find((k) => k.key === 'GEMINI_MODEL')?.display ?? 'default'}`} />
      </div>
      <Group title="Gemini provider"><KeyList keys={gem} onChanged={onChanged} /></Group>
      <ModelSettings keys={data.keys.filter((k) => k.group === 'model')} onChanged={onChanged} />
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------- Whop

const WHOP_EXAMPLE = ['# Whop settings Zedue reads (placeholders)', 'CRM_WHOP_API_KEY=your_company_api_key', 'WHOP_COMPANY_ID=biz_xxxxxxxxx', 'WHOP_WEBHOOK_SECRET=whsec_xxxxxxxx', 'WHOP_CRM_WEBHOOK_SECRET=whsec_xxxxxxxx'].join('\n')

export function WhopPanel({ data, onChanged }: { data: ConfigList; onChanged: () => void }) {
  const h = data.health
  const [busy, setBusy] = useState(false)
  const [out, setOut] = useState<{ ok: boolean; message: string } | null>(null)
  const testApi = async () => {
    setBusy(true)
    setOut(null)
    try {
      const r = await cfgPost<{ ok: boolean; test: { message: string } }>('test', { key: h.whopApi.via === 'WHOP_API_KEY' ? 'WHOP_API_KEY' : 'CRM_WHOP_API_KEY' })
      setOut({ ok: r.ok, message: r.test.message })
      onChanged()
    } catch (e) {
      setOut({ ok: false, message: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="grid gap-4">
      <EncryptionNotice h={h} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Whop API" value={h.whopApi.configured ? 'Configured' : 'Missing'} tone={h.whopApi.configured ? 'ok' : 'bad'} hint={h.whopApi.via ? `Using ${h.whopApi.via} (${sourceLabel(h.whopApi.source)})` : 'Set CRM_WHOP_API_KEY'} />
        <Stat label="Company" value={h.whopCompany.value ?? 'Not set'} tone={h.whopCompany.configured ? 'ok' : 'warn'} />
        <Stat label="Billing webhook secret" value={h.whopWebhook.configured ? 'Configured' : 'Missing'} tone={h.whopWebhook.configured ? 'ok' : 'bad'} hint={`Source: ${sourceLabel(h.whopWebhook.source)}`} />
        <Stat label="Last API test" value={h.whopApi.lastTest ? (h.whopApi.lastTest.ok ? 'Passed' : 'Failed') : 'Never'} tone={h.whopApi.lastTest ? (h.whopApi.lastTest.ok ? 'ok' : 'bad') : undefined} hint={h.whopApi.lastTest?.at ? when(h.whopApi.lastTest.at) : undefined} />
      </div>
      <Group title="Whop API credentials and company" actions={<Button size="xs" icon="Play" disabled={busy || !h.whopApi.configured} onClick={testApi}>{busy ? 'Testing…' : 'Test connection (read-only)'}</Button>}>
        {out && <div className="px-4 pt-3"><Notice tone={out.ok ? 'success' : 'danger'}>{out.message}</Notice></div>}
        <KeyList keys={data.keys.filter((k) => k.group === 'whop')} onChanged={onChanged} />
      </Group>
      <Group title="Whop webhooks and billing"><KeyList keys={data.keys.filter((k) => k.group === 'billing')} onChanged={onChanged} /></Group>
      <BulkImport keys={data.keys} example={WHOP_EXAMPLE} onChanged={onChanged} />
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------- environment

type EnvFilter = 'all' | 'owner' | 'deployment' | 'unset'
const ENV_EXAMPLE = ['# any owner-managed setting (placeholders)', 'EMAIL_FROM="Zedue <hello@example.com>"', 'RESEND_API_KEY=re_xxxxxxxx', 'CRON_SECRET=a-long-random-string'].join('\n')

export function EnvPanel({ data, onChanged }: { data: ConfigList; onChanged: () => void }) {
  const [filter, setFilter] = useState<EnvFilter>('all')
  const keys = data.keys.filter((k) => filter === 'all' || (filter === 'owner' ? k.source === 'owner' : filter === 'deployment' ? k.source === 'deployment' || k.source === 'platform' : k.source === 'unset'))
  const groups = [...new Set(keys.map((k) => k.group))]
  return (
    <div className="grid gap-4">
      <EncryptionNotice h={data.health} />
      <div className="flex flex-wrap items-center gap-3">
        <Segmented options={[{ id: 'all', label: `All (${data.keys.length})` }, { id: 'owner', label: 'Owner-managed' }, { id: 'deployment', label: 'Deployment / runtime' }, { id: 'unset', label: 'Not set' }]} value={filter} onChange={setFilter} />
        <span className="text-xs text-muted">Owner-managed values override deployment values for new requests, without a redeploy. Platform, bootstrap and deployment values are read-only here.</span>
      </div>
      {groups.length === 0 ? <EmptyState icon="KeyRound" title="Nothing matches" description="Try another filter." /> : groups.map((g) => <Group key={g} title={data.groups[g] ?? g}><KeyList keys={keys.filter((k) => k.group === g)} onChanged={onChanged} /></Group>)}
      <BulkImport keys={data.keys} example={ENV_EXAMPLE} onChanged={onChanged} />
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------- history

const OUTCOME_COLOR = { ok: GREEN, failed: RED, rejected: AMBER } as const

export function HistoryPanel() {
  const [offset, setOffset] = useState(0)
  const q = useApiData<{ logs: AuditRow[]; total: number }>(`${CONFIG_PATH}/audit?limit=50&offset=${offset}`)
  return (
    <div>
      <SectionHeader readOnly title="Configuration history" description="Every add, rotation, test, rollback and removal: who, when and which version. Values are never recorded; versions are told apart by a keyed fingerprint." actions={<Button size="sm" icon="RefreshCw" onClick={q.reload}>Refresh</Button>} />
      <Loadable q={q}>
        {(d) => (
          <>
            {d.logs.length === 0 ? <EmptyState icon="History" title="No configuration changes yet" description="Changes made on the Configuration tabs appear here." /> : (
              <Card>
                <ul className="divide-y divide-line">
                  {d.logs.map((l) => (
                    <li key={l.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-[13px]">
                      <Badge>{l.action.replace(/_/g, ' ')}</Badge>
                      {l.config_key && <code className="font-mono text-[12px] font-medium">{l.config_key}</code>}
                      {l.version !== null && <span className="text-xs text-muted">v{l.version}</span>}
                      <Badge color={OUTCOME_COLOR[l.outcome]}>{l.outcome}</Badge>
                      {typeof l.detail?.fingerprint === 'string' && <span className="font-mono text-xs text-muted">#{l.detail.fingerprint}</span>}
                      {typeof l.detail?.message === 'string' && <span className="max-w-md truncate text-xs text-muted">{l.detail.message}</span>}
                      {Array.isArray(l.detail?.keys) && <span className="max-w-md truncate text-xs text-muted">{(l.detail.keys as string[]).join(', ')}</span>}
                      <span className="ml-auto text-xs text-muted">{l.actor_email ?? 'system'} · {when(l.created_at, 'MMM d, yyyy HH:mm:ss')}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            <div className="mt-3 flex items-center justify-between text-xs text-muted"><span>{d.total === 0 ? '' : `${offset + 1}–${Math.min(offset + 50, d.total)} of ${d.total}`}</span><div className="flex gap-2"><Button size="xs" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>Newer</Button><Button size="xs" disabled={offset + 50 >= d.total} onClick={() => setOffset(offset + 50)}>Older</Button></div></div>
          </>
        )}
      </Loadable>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------------- health

export function HealthPanel({ data }: { data: ConfigList }) {
  const h = data.health
  return (
    <div className="grid gap-4">
      <EncryptionNotice h={h} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Gemini" value={h.gemini.configured ? (h.gemini.lastTest?.ok === false ? 'Failing' : 'Configured') : 'Missing'} tone={!h.gemini.configured || h.gemini.lastTest?.ok === false ? 'bad' : 'ok'} hint={`${sourceLabel(h.gemini.source)}${h.gemini.activeVersion ? ` · v${h.gemini.activeVersion}` : ''}`} />
        <Stat label="Whop API" value={h.whopApi.configured ? (h.whopApi.lastTest?.ok === false ? 'Failing' : 'Configured') : 'Missing'} tone={!h.whopApi.configured || h.whopApi.lastTest?.ok === false ? 'bad' : 'ok'} hint={h.whopApi.via ?? undefined} />
        <Stat label="Whop webhook" value={h.whopWebhook.configured ? 'Configured' : 'Missing'} tone={h.whopWebhook.configured ? 'ok' : 'bad'} hint={sourceLabel(h.whopWebhook.source)} />
        <Stat label="Encryption" value={h.encryptionReady ? 'Ready' : 'Key missing'} tone={h.encryptionReady ? 'ok' : 'bad'} />
        <Stat label="Owner-managed settings" value={String(h.ownerManagedKeys)} />
        <Stat label="Effective config version" value={String(h.effectiveVersion)} hint="Sum of active owner versions; changes on every activation" />
        <Stat label="Pending versions" value={String(h.pendingVersions)} tone={h.pendingVersions ? 'warn' : undefined} />
        <Stat label="Missing required" value={h.missingRequired.length ? String(h.missingRequired.length) : 'None'} tone={h.missingRequired.length ? 'bad' : 'ok'} hint={h.missingRequired.join(', ') || undefined} />
      </div>
      {h.unreadable.length > 0 && <Notice tone="danger">These owner values cannot be decrypted with the current encryption key, so their deployment values are used: {h.unreadable.join(', ')}. Restore the previous key as INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS or re-enter the values.</Notice>}
      <Card className="p-4 text-[13px]">
        <div className="font-medium">Deployment configuration status</div>
        <p className="mt-1 text-muted">{h.deployment.note}</p>
        <p className="mt-1 text-muted">Pending deployment changes: none tracked (no control-plane integration). To change a deployment value, use <code>{h.deployment.route}</code>.</p>
      </Card>
      <Card className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-[13px]">
          <caption className="sr-only">Every setting and where its value comes from</caption>
          <thead className="border-b border-line bg-subtle/50 text-xs text-muted"><tr><th scope="col" className="px-4 py-2.5 font-medium">Setting</th><th scope="col" className="px-3 py-2.5 font-medium">Source</th><th scope="col" className="px-3 py-2.5 font-medium">Managed by</th><th scope="col" className="px-3 py-2.5 font-medium">Last validation</th></tr></thead>
          <tbody className="divide-y divide-line">
            {data.keys.map((k) => (
              <tr key={k.key}>
                <td className="px-4 py-2"><code className="font-mono text-[12px]">{k.key}</code>{k.required && <span className="ml-1 text-danger" title="Required">*</span>}</td>
                <td className="px-3 py-2"><SourceBadge k={k} /></td>
                <td className="px-3 py-2 text-xs text-muted">{{ dynamic: 'Owner or deployment', platform: 'Whop platform', bootstrap: 'Deployment secret (bootstrap)', deployment: 'Deployment / build' }[k.management]}</td>
                <td className="px-3 py-2">{k.lastTest ? <TestLine t={k.lastTest} /> : <span className="text-xs text-muted">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  )
}

/** Compact status for the AI pipeline tab (spec 27): provider health and config versions, never values. */
export function ConfigHealthStrip() {
  const q = useApiData<{ health: Health }>(`${CONFIG_PATH}/status`)
  const h = q.data?.health
  if (!h) return null
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px]">
      <Badge color={h.gemini.configured ? (h.gemini.lastTest?.ok === false ? RED : GREEN) : RED}>Gemini: {h.gemini.configured ? `${sourceLabel(h.gemini.source)}${h.gemini.activeVersion ? ` v${h.gemini.activeVersion}` : ''}` : 'missing'}{h.gemini.lastTest ? ` · last test ${h.gemini.lastTest.ok ? 'passed' : 'failed'}` : ''}</Badge>
      <Badge color={h.whopApi.configured ? (h.whopApi.lastTest?.ok === false ? RED : GREEN) : RED}>Whop API: {h.whopApi.configured ? h.whopApi.via : 'missing'}</Badge>
      <Badge color={h.whopWebhook.configured ? GREEN : RED}>Whop webhook: {h.whopWebhook.configured ? 'configured' : 'missing'}</Badge>
      <Badge color={BLUE}>Config version {h.effectiveVersion}</Badge>
    </div>
  )
}
