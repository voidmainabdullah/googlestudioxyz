import { useState } from 'react'
import { Button } from '#/components/ui/Button'
import { Input } from '#/components/ui/controls'
import { Badge, Notice } from '#/components/ui/misc'
import { errorMessage } from '#/lib/api'
import { OwnerSelect, type Opt } from '../ui'
import { AMBER, cfgDelete, cfgPost, GREEN, ManagementBadge, RED, SourceBadge, TestLine, when, type KeyStatus, type TestResult } from './shared'

type Mode = null | 'edit' | 'remove' | 'versions'
type Activate = 'after_test' | 'never' | 'now'
type Outcome = { ok: boolean; message: string; test?: TestResult }

const ROUTE: Record<KeyStatus['management'], string> = {
  dynamic: '',
  platform: 'Managed by the Whop runtime. Zedue shows its source but never overrides it.',
  bootstrap: 'Set as a deployment secret with whop apps secrets, then redeploy. Not editable here by design.',
  deployment: 'Set where the site is built or deployed (whop apps secrets / build settings). Not editable here.',
}

const STATUS_COLOR: Record<string, string | undefined> = { active: GREEN, failed: RED, pending: AMBER }

/** One configuration key: status, source, last test, and (for owner-managed keys) write-only edit, test, versions and removal. */
export function KeyRow({ k, onChanged }: { k: KeyStatus; onChanged: () => void }) {
  const [mode, setMode] = useState<Mode>(null)
  const [value, setValue] = useState('')
  const [activate, setActivate] = useState<Activate>('after_test')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [out, setOut] = useState<Outcome | null>(null)

  const run = async (label: string, fn: () => Promise<Outcome>, after?: () => void) => {
    setBusy(label)
    setOut(null)
    try {
      const r = await fn()
      setOut(r)
      after?.()
      onChanged()
    } catch (e) {
      setOut({ ok: false, message: errorMessage(e) })
    } finally {
      setBusy(null)
    }
  }

  const expectedActive = k.activeVersionId ?? ''
  const save = () =>
    run('save', async () => {
      const r = await cfgPost<{ ok: boolean; message: string; test?: TestResult }>('update', { key: k.key, value, activate, expectedActive })
      return { ok: r.ok, message: r.message, test: r.test }
    }, () => { setValue(''); setMode(null) })
  const testCandidate = () => run('test-candidate', async () => { const r = await cfgPost<{ ok: boolean; test: TestResult }>('test', { key: k.key, value }); return { ok: r.ok, message: r.test.message } })
  const testCurrent = () => run('test', async () => { const r = await cfgPost<{ ok: boolean; test: TestResult }>('test', { key: k.key }); return { ok: r.ok, message: r.test.message } })
  const remove = () => run('remove', async () => { const r = await cfgDelete<{ ok: boolean; message: string }>(k.key, { confirm, expectedActive }); return r }, () => { setConfirm(''); setMode(null) })
  const activateVersion = (id: string, rollback: boolean) => run(`act-${id}`, () => cfgPost(rollback ? 'rollback' : 'activate', { key: k.key, versionId: id, expectedActive }))
  const testVersion = (id: string) => run(`test-${id}`, async () => { const r = await cfgPost<{ ok: boolean; test: TestResult }>('test', { key: k.key, versionId: id }); return { ok: r.ok, message: r.test.message } })
  const discard = (id: string) => run(`discard-${id}`, () => cfgPost('discard', { key: k.key, versionId: id }))

  const modes: Opt<Activate>[] = k.testable
    ? [{ value: 'after_test', label: 'Test, then activate if it passes' }, { value: 'never', label: 'Save as pending (activate later)' }, { value: 'now', label: 'Activate now without testing' }]
    : [{ value: 'after_test', label: 'Validate and activate' }, { value: 'never', label: 'Save as pending (activate later)' }]

  return (
    <li className="px-4 py-3 text-[13px]">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-56 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <code className="font-mono text-[12.5px] font-semibold">{k.key}</code>
            <SourceBadge k={k} />
            <Badge>{k.secret ? 'Secret' : 'Public'}</Badge>
            {k.required && <Badge color={k.configured || k.usingFallback ? undefined : RED}>Required{k.requiredFor ? ` for ${k.requiredFor}` : ''}</Badge>}
            <ManagementBadge m={k.management} />
          </div>
          <div className="mt-0.5 text-muted">{k.label}. {k.description}</div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
            <span>Value: <span className="font-medium text-fg">{k.display ?? (k.usingFallback ? `not set (using ${k.usingFallback})` : 'Not set')}</span></span>
            {k.source === 'owner' && k.deploymentSet && <span>Deployment value also set (used if this is removed)</span>}
            {k.updatedAt && <span>Updated {when(k.updatedAt)}</span>}
          </div>
          <div className="mt-1"><TestLine t={k.lastTest} /></div>
          {k.unreadable && <p className="mt-1 text-xs text-danger">The owner value {k.unreadable}; the deployment value is used instead.</p>}
          {(k.note || ROUTE[k.management]) && <p className="mt-1 text-xs text-muted">{k.note ?? ROUTE[k.management]}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {k.editable && <Button size="xs" icon={k.source === 'owner' ? 'RefreshCw' : 'Plus'} onClick={() => setMode(mode === 'edit' ? null : 'edit')}>{k.source === 'owner' || k.configured ? 'Replace' : 'Add'}</Button>}
          {k.testable && <Button size="xs" icon="Play" disabled={!!busy || (!k.configured && !k.usingFallback)} onClick={testCurrent}>{busy === 'test' ? 'Testing…' : 'Test'}</Button>}
          {k.editable && k.versions.length > 0 && <Button size="xs" variant="ghost" icon="History" onClick={() => setMode(mode === 'versions' ? null : 'versions')}>Versions ({k.versions.length})</Button>}
          {k.editable && k.source === 'owner' && <Button size="xs" variant="ghost" icon="Trash2" onClick={() => setMode(mode === 'remove' ? null : 'remove')}>Remove</Button>}
        </div>
      </div>

      {mode === 'edit' && (
        <form className="mt-3 grid gap-2 rounded-lg border border-line bg-subtle/40 p-3" onSubmit={(e) => { e.preventDefault(); if (value.trim()) save() }}>
          <label className="text-xs font-medium" htmlFor={`v-${k.key}`}>{k.source === 'owner' || k.configured ? 'New value' : 'Value'}{k.secret && <span className="font-normal text-muted"> (write-only: it is never shown again after saving)</span>}</label>
          <Input id={`v-${k.key}`} type={k.secret ? 'password' : 'text'} autoComplete={k.secret ? 'new-password' : 'off'} spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)} placeholder={k.secret ? (k.configured ? 'Configured — value hidden' : 'Paste the value') : (k.display ?? '')} maxLength={4096} />
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-72"><OwnerSelect aria-label="When to activate" size="sm" value={activate} onChange={setActivate} options={modes} /></div>
            <Button size="sm" variant="primary" type="submit" disabled={!value.trim() || !!busy}>{busy === 'save' ? 'Saving…' : 'Save changes'}</Button>
            {k.testable && <Button size="sm" disabled={!value.trim() || !!busy} onClick={testCandidate}>{busy === 'test-candidate' ? 'Testing…' : 'Test without saving'}</Button>}
            <Button size="sm" variant="ghost" onClick={() => { setMode(null); setValue('') }}>Cancel</Button>
          </div>
          {activate === 'now' && <p className="text-xs text-muted">The value becomes active immediately, even if it would fail a test. The previous version is kept for rollback.</p>}
        </form>
      )}

      {mode === 'remove' && (
        <div className="mt-3 grid gap-2 rounded-lg border border-danger/40 bg-danger/5 p-3 text-xs">
          <p>
            Removing the owner value {k.deploymentSet ? 'switches this setting back to the deployment value.' : k.dependents.length ? <>leaves it unset: <b>{k.dependents.join(', ')}</b> will stop working until a value is added.</> : 'leaves it unset (the built-in default applies).'} The version is kept as retired so you can roll back.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Input aria-label={`Type ${k.key} to confirm`} className="w-72" placeholder={`Type ${k.key} to confirm`} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            <Button size="sm" variant="danger" disabled={confirm !== k.key || !!busy} onClick={remove}>{busy === 'remove' ? 'Removing…' : 'Remove owner value'}</Button>
            <Button size="sm" variant="ghost" onClick={() => setMode(null)}>Cancel</Button>
          </div>
        </div>
      )}

      {mode === 'versions' && (
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
          {k.versions.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
              <span className="w-8 font-medium">v{v.version}</span>
              <Badge color={STATUS_COLOR[v.status]}>{v.status}</Badge>
              {v.fingerprint && <span className="font-mono text-muted" title="Keyed fingerprint: tells versions apart without revealing the value">#{v.fingerprint}</span>}
              <span className="text-muted">saved {when(v.createdAt, 'MMM d, HH:mm')}{v.activatedAt ? ` · activated ${when(v.activatedAt, 'MMM d, HH:mm')}` : ''}</span>
              {v.test && <span style={{ color: v.test.ok ? GREEN : RED }}>{v.test.ok ? 'test passed' : 'test failed'}</span>}
              <span className="ml-auto flex gap-1.5">
                {v.canActivate && k.testable && <Button size="xs" variant="ghost" disabled={!!busy} onClick={() => testVersion(v.id)}>Test</Button>}
                {v.canActivate && <Button size="xs" disabled={!!busy} onClick={() => activateVersion(v.id, v.status === 'retired')}>{busy === `act-${v.id}` ? 'Working…' : v.status === 'retired' ? 'Roll back to this' : 'Activate'}</Button>}
                {v.canActivate && <Button size="xs" variant="ghost" disabled={!!busy} onClick={() => discard(v.id)}>Discard</Button>}
              </span>
            </li>
          ))}
        </ul>
      )}

      {out && (
        <div className="mt-2">
          <Notice tone={out.ok ? 'success' : 'danger'}>
            {out.message}
            {out.test && out.test.message !== out.message && <div className="mt-0.5 text-xs text-muted">Test: {out.test.message}</div>}
          </Notice>
        </div>
      )}
    </li>
  )
}
