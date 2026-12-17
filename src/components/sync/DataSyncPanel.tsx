import { useCallback, useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'
import { Button } from '#/components/ui/Button'
import { Icon } from '#/components/ui/Icon'
import { Modal } from '#/components/ui/Modal'
import { useAuthStore } from '#/genius/auth/authStore'
import { claimRecovery, currentSource, discardRecovery, itemsFrom, lastReport, listRecovery, quarantine, runMigration, wasParked, type MigrationReport, type RecoveryItem } from '#/crm/migration/engine'
import { adoptWorkspace, resolveConflict, syncNow, useSyncStore } from '#/crm/sync/engine'
import { findAmbiguousData, type AmbiguousData } from '#/services/storage/storageService'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import { cn } from '#/utils/id'

export const useDataSyncPanel = create<{ open: boolean; setOpen: (v: boolean) => void }>((set) => ({ open: false, setOpen: (open) => set({ open }) }))

const Section = ({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) => (
  <section className="space-y-2">
    <div>
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </div>
    {children}
  </section>
)

function ReportView({ r }: { r: MigrationReport }) {
  const tone = r.status === 'completed' ? 'text-success' : r.status === 'failed' ? 'text-danger' : 'text-warning'
  const label = { running: 'In progress', failed: 'Stopped before it finished', completed: 'Copied and verified', completed_with_issues: 'Finished with issues' }[r.status]
  const pct = r.batches.total ? Math.round((r.batches.done / r.batches.total) * 100) : 0
  return (
    <div className="space-y-2 rounded-lg border border-line bg-subtle/40 p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className={cn('font-semibold', tone)}>{label}</span>
        <span className="text-muted">{r.batches.done} of {r.batches.total} batches{r.batches.resumed ? ` (${r.batches.resumed} already on the server)` : ''}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded bg-line"><div className="h-full bg-primary transition-[width]" style={{ width: `${pct}%` }} /></div>
      <table className="w-full text-left">
        <thead className="text-muted"><tr><th className="font-normal">Kind</th><th className="font-normal">Items</th><th className="font-normal">Copied</th><th className="font-normal">Already there</th><th className="font-normal">Newer in database</th></tr></thead>
        <tbody>
          {(['workspace', 'module', 'record', 'object'] as const).map((k) => (
            <tr key={k}><td className="capitalize">{k}s</td><td>{r.totals[k].items}</td><td>{r.totals[k].applied}</td><td>{r.totals[k].alreadyPresent}</td><td>{r.totals[k].newerInDatabase}</td></tr>
          ))}
        </tbody>
      </table>
      {r.verify && (
        <p>
          Verification: {r.verify.present} of {r.verify.checked} items found in the database.
          {r.verify.missing.length > 0 && ` Missing: ${r.verify.missing.slice(0, 8).map((m) => `${m.kind} ${m.id}`).join(', ')}${r.verify.missing.length > 8 ? ` and ${r.verify.missing.length - 8} more` : ''}.`}
        </p>
      )}
      {(r.conflicts.length > 0 || r.orphans.length > 0 || r.errors.length > 0) && (
        <p className="text-warning">
          {r.conflicts.length} conflict(s), {r.orphans.length} item(s) whose module is missing, {r.errors.length} error(s). These were not copied; your browser copy is unchanged.
          {r.errors[0] ? ` First error: ${String((r.errors[0] as { error?: unknown }).error ?? '')}` : ''}
        </p>
      )}
      {r.recordsWithDanglingLinks ? <p className="text-muted">{r.recordsWithDanglingLinks} record(s) link to records that were not found.</p> : null}
      {r.failure && <p className="text-danger">{r.failure} Run it again to resume where it stopped.</p>}
      <p className="text-muted">Nothing was deleted from this browser.</p>
    </div>
  )
}

export function DataSyncPanel() {
  const { open, setOpen } = useDataSyncPanel()
  const sync = useSyncStore()
  const userId = useAuthStore((s) => s.userId)
  const workspaces = useWorkspaceStore((s) => s.workspaces)
  const modules = useModuleStore((s) => s.modules)
  const records = useRecordStore((s) => s.records)
  const [report, setReport] = useState<MigrationReport | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ambiguous, setAmbiguous] = useState<(AmbiguousData & { parkedId: string | null })[]>([])
  const [recovery, setRecovery] = useState<RecoveryItem[] | null>(null)
  const online = sync.mode === 'online'

  const refresh = useCallback(async () => {
    setReport(lastReport())
    if (!userId) return
    const found = findAmbiguousData(userId)
    setAmbiguous(await Promise.all(found.map(async (a) => ({ ...a, parkedId: await wasParked(a) }))))
    if (online) setRecovery(await listRecovery().catch(() => null))
  }, [userId, online])

  useEffect(() => {
    if (open) void refresh()
  }, [open, refresh])

  const localOnly = useMemo(
    () => sync.localOnly.map((id) => ({ ws: workspaces.find((w) => w.id === id), id, modules: modules.filter((m) => m.workspaceId === id).length, records: records.filter((r) => r.workspaceId === id).length })),
    [sync.localOnly, workspaces, modules, records],
  )

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
      void refresh()
    }
  }

  const copyToCloud = (ids: string[]) =>
    run('copy', async () => {
      if (!userId) throw new Error('Sign in first.')
      const r = await runMigration({ source: 'namespaced', sourceKey: `u:${userId}`, items: itemsFrom(currentSource(), new Set(ids)), onProgress: setReport })
      setReport(r)
      for (const ws of r.verifiedWorkspaces) await adoptWorkspace(ws)
    })

  const personal = workspaces.find((w) => w.kind === 'home')?.id

  return (
    <Modal open={open} onClose={() => setOpen(false)} title="Data & sync" description="Where your CRM data lives, and moving browser data into your account." size="lg">
      <div className="space-y-5">
        <div className="flex items-center justify-between gap-3 rounded-lg border border-line p-3 text-sm">
          <div className="flex items-center gap-2">
            <Icon name={online ? 'Cloud' : 'HardDrive'} size={16} />
            <span>
              {online ? 'Synced with the database' : sync.mode === 'local' ? 'Local mode: saved in this browser only' : sync.mode === 'offline' ? 'Offline: changes are kept here until the server is back' : 'Connecting…'}
              {sync.realtime === 'live' && online ? ' · live updates on' : ''}
            </span>
          </div>
          <Button size="xs" icon="RefreshCw" disabled={sync.mode === 'local' || !!busy} onClick={() => run('sync', syncNow)}>Sync now</Button>
        </div>
        {sync.reason && sync.mode !== 'online' && <p className="text-xs text-muted">{sync.reason}{sync.missing?.length ? ` Missing: ${sync.missing.join(', ')}.` : ''}</p>}
        {error && <p className="rounded-md bg-danger/10 p-2 text-xs text-danger">{error}</p>}

        {sync.conflicts.length > 0 && (
          <Section title="Conflicts" hint="These were changed here and on the server. Nothing was overwritten; choose which copy to keep.">
            <ul className="divide-y divide-line rounded-lg border border-line">
              {sync.conflicts.map((c) => (
                <li key={c.key} className="flex items-center justify-between gap-2 p-2 text-sm">
                  <span className="min-w-0 truncate">{c.label}{c.server === null ? ' (deleted on the server)' : c.local === null ? ' (deleted here)' : ''}</span>
                  <span className="flex shrink-0 gap-1">
                    <Button size="xs" onClick={() => resolveConflict(c.key, 'mine')}>Keep mine</Button>
                    <Button size="xs" variant="soft" onClick={() => resolveConflict(c.key, 'theirs')}>Use server copy</Button>
                  </span>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {sync.rejected.length > 0 && (
          <Section title="Changes the server refused" hint="They stay in this browser. Edit the item to try again.">
            <ul className="space-y-1 text-xs">
              {sync.rejected.map((r) => <li key={r.key}><span className="font-medium">{r.label}</span>: {r.message}</li>)}
            </ul>
          </Section>
        )}

        <Section title="Workspaces only in this browser" hint="Copy them into your account. Every item is checked in the database afterwards; only then does the workspace start syncing. Your browser copy is never deleted.">
          {localOnly.length === 0 ? (
            <p className="text-xs text-muted">{online ? 'None: everything here is in your account.' : 'Available once the database is reachable.'}</p>
          ) : (
            <>
              <ul className="divide-y divide-line rounded-lg border border-line">
                {localOnly.map((w) => (
                  <li key={w.id} className="flex items-center justify-between gap-2 p-2 text-sm">
                    <span className="min-w-0 truncate">{w.ws?.name ?? w.id}<span className="text-muted"> · {w.modules} modules, {w.records} records</span></span>
                    <Button size="xs" disabled={!online || !!busy} onClick={() => copyToCloud([w.id])}>Copy to account</Button>
                  </li>
                ))}
              </ul>
              <Button size="sm" variant="primary" icon="Upload" disabled={!online || !!busy} onClick={() => copyToCloud(localOnly.map((w) => w.id))}>
                {busy === 'copy' ? 'Copying…' : report?.status === 'failed' ? 'Resume copy' : 'Copy all to account'}
              </Button>
            </>
          )}
          {report && <ReportView r={report} />}
        </Section>

        {(ambiguous.length > 0 || (recovery && recovery.some((r) => r.status === 'quarantined'))) && (
          <Section title="Unassigned browser data" hint="Data saved in this browser before accounts existed (or in local mode) cannot be attributed to anyone, so it was not added to your account. You can park it in your private recovery area, then claim or discard it.">
            {ambiguous.map((a) => (
              <div key={a.source} className="flex items-center justify-between gap-2 rounded-lg border border-line p-2 text-sm">
                <span>{a.source === 'legacy_unnamespaced' ? 'From before accounts' : 'From local mode'}<span className="text-muted"> · {a.counts.workspaces} workspaces, {a.counts.modules} modules, {a.counts.records} records</span></span>
                {a.parkedId ? <span className="text-xs text-success">Parked in your recovery area</span> : <Button size="xs" disabled={!online || !!busy} onClick={() => run('park', async () => void (await quarantine(a)))}>Park in recovery area</Button>}
              </div>
            ))}
            {recovery?.filter((r) => r.status === 'quarantined').map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-2 rounded-lg border border-line p-2 text-sm">
                <span>Parked {new Date(r.createdAt).toLocaleString()}</span>
                <span className="flex gap-1">
                  <Button size="xs" disabled={!online || !!busy || !personal} onClick={() => run('claim', async () => {
                    const rep = await claimRecovery(r.id, personal!, setReport)
                    setReport(rep)
                    for (const ws of rep.verifiedWorkspaces) await adoptWorkspace(ws)
                  })}>Claim into my account</Button>
                  <Button size="xs" variant="danger" disabled={!online || !!busy} onClick={() => run('discard', async () => void (await discardRecovery(r.id)))}>Discard</Button>
                </span>
              </div>
            ))}
          </Section>
        )}
      </div>
    </Modal>
  )
}
