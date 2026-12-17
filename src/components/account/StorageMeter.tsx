import { formatBytes, usagePercent } from '#/lib/storageQuota'
import { cn } from '#/utils/id'

/** Used / remaining / limit for the cloud allocation. The limit always comes from the user's plan in the database. */
export function StorageMeter({ used, limit, className }: { used: number; limit: number; className?: string }) {
  const pct = usagePercent({ usedBytes: used, reservedBytes: 0, limitBytes: limit })
  return (
    <div className={className}>
      <div className="mb-1.5 flex items-baseline justify-between text-[13px]">
        <span><strong className="font-semibold">{formatBytes(used)}</strong> <span className="text-muted">of {formatBytes(limit)} used</span></span>
        <span className="text-muted tabular-nums">{formatBytes(Math.max(0, limit - used))} left</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-subtle" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label="Cloud storage used">
        <div className={cn('h-full rounded-full transition-all', pct >= 90 ? 'bg-danger' : 'bg-primary')} style={{ width: `${Math.max(pct > 0 ? 2 : 0, pct)}%` }} />
      </div>
    </div>
  )
}
