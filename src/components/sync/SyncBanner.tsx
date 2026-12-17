import { useEffect, useState } from 'react'
import { Button } from '#/components/ui/Button'
import { Icon } from '#/components/ui/Icon'
import { useAuthStore } from '#/genius/auth/authStore'
import { syncNow, useSyncStore } from '#/crm/sync/engine'
import { findAmbiguousData } from '#/services/storage/storageService'
import { cn } from '#/utils/id'
import { useDataSyncPanel } from './DataSyncPanel'

/** One line above the page saying where data lives right now, and what needs the person's attention. */
export function SyncBanner() {
  const s = useSyncStore()
  const userId = useAuthStore((st) => st.userId)
  const openPanel = useDataSyncPanel((p) => p.setOpen)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [ambiguous, setAmbiguous] = useState(0)
  useEffect(() => {
    if (userId) setAmbiguous(findAmbiguousData(userId).length)
  }, [userId])

  const msg =
    s.conflicts.length ? { id: 'conflicts', tone: 'warn', icon: 'AlertTriangle', text: `${s.conflicts.length} change${s.conflicts.length === 1 ? '' : 's'} conflict with the server. Nothing was overwritten.`, action: 'Review' }
    : s.mode === 'local' ? { id: 'local', tone: 'warn', icon: 'HardDrive', text: 'Local mode: the CRM database is not available, so changes are saved in this browser only.', action: 'Details' }
    : s.mode === 'offline' ? { id: 'offline', tone: 'warn', icon: 'Cloud', text: `Offline: your changes are kept here and will sync when the server is back.${s.reason ? ` (${s.reason})` : ''}`, action: 'Retry' }
    : s.mode === 'online' && s.localOnly.length ? { id: 'localOnly', tone: 'info', icon: 'Upload', text: `${s.localOnly.length} workspace${s.localOnly.length === 1 ? ' is' : 's are'} only in this browser.`, action: 'Copy to account' }
    : s.mode === 'online' && ambiguous ? { id: 'ambiguous', tone: 'info', icon: 'Info', text: 'This browser has unassigned data from before accounts. It was not added to your account.', action: 'Review' }
    : s.rejected.length ? { id: 'rejected', tone: 'warn', icon: 'AlertTriangle', text: `${s.rejected.length} change${s.rejected.length === 1 ? ' was' : 's were'} refused by the server and kept in this browser.`, action: 'Details' }
    : null
  if (!msg || dismissed === msg.id) return null
  return (
    <div role="status" className={cn('no-print flex items-center gap-2 border-b px-3 py-1.5 text-xs sm:px-4', msg.tone === 'warn' ? 'border-warning/30 bg-warning/10 text-fg' : 'border-primary/20 bg-primary/5 text-fg')}>
      <Icon name={msg.icon} size={14} className={msg.tone === 'warn' ? 'text-warning' : 'text-primary'} />
      <span className="min-w-0 flex-1">{msg.text}</span>
      <Button size="xs" variant="ghost" onClick={() => (msg.id === 'offline' ? void syncNow() : openPanel(true))}>{msg.action}</Button>
      {msg.id !== 'conflicts' && <button type="button" aria-label="Dismiss" className="text-muted hover:text-fg" onClick={() => setDismissed(msg.id)}><Icon name="X" size={14} /></button>}
    </div>
  )
}
