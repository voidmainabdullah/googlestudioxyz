import { Cloud, CloudOff, Loader2 } from 'lucide-react'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { usePrefSync } from '#/lib/prefs/userPrefs'

/** Where a customisation is kept: on the account (synced), only in this browser, or "Setup required" with what is missing. */
export function PrefSyncNotice({ what = 'This layout' }: { what?: string }) {
  const { status, missing, message } = usePrefSync()
  if (status === 'setup_required') {
    return (
      <SetupRequired missing={missing} title="Setup required to sync">
        {what} is saved in this browser. {message}
      </SetupRequired>
    )
  }
  const line =
    status === 'synced' ? { icon: <Cloud size={13} aria-hidden />, text: `${what} is saved to your account.` }
    : status === 'syncing' ? { icon: <Loader2 size={13} aria-hidden className="animate-spin" />, text: 'Syncing with your account…' }
    : status === 'error' ? { icon: <CloudOff size={13} aria-hidden className="text-warning" />, text: `${what} is saved in this browser; the account copy could not be updated (${message ?? 'network error'}).` }
    : { icon: <CloudOff size={13} aria-hidden />, text: `${what} is saved in this browser. ${message ?? ''}` }
  return <p role="status" className="flex items-center gap-1.5 text-xs text-muted">{line.icon}<span>{line.text}</span></p>
}
