import type { ProtectedAction } from './policy'

/**
 * Unusual-activity detection: a sliding window per action. It never blocks anything; it adds a warning to the
 * confirmation and flags the audit entry for admins.
 */
export interface UnusualRule {
  action: ProtectedAction
  windowMs: number
  /** this many operations inside the window is unusual */
  maxOps?: number
  /** this many records / rows / recipients inside the window is unusual */
  maxCount?: number
  message: (ops: number, count: number) => string
}

const MIN = 60_000

export const UNUSUAL_RULES: UnusualRule[] = [
  { action: 'delete', windowMs: 5 * MIN, maxOps: 5, maxCount: 50, message: (o, c) => `${c} records were deleted in ${o} operations over the last few minutes.` },
  { action: 'permanent_delete', windowMs: 10 * MIN, maxOps: 3, maxCount: 25, message: (_o, c) => `${c} records were permanently deleted in the last 10 minutes.` },
  { action: 'export', windowMs: 15 * MIN, maxOps: 4, maxCount: 5000, message: (o, c) => `${o} exports (${c} rows) in the last 15 minutes.` },
  { action: 'message', windowMs: 60 * MIN, maxCount: 500, message: (_o, c) => `${c} messages were sent in the last hour.` },
  { action: 'permission_change', windowMs: 10 * MIN, maxOps: 5, message: (o) => `${o} permission changes in the last 10 minutes.` },
  { action: 'disconnect_integration', windowMs: 30 * MIN, maxOps: 3, message: (o) => `${o} integrations were disconnected in the last 30 minutes.` },
]

export interface ActivityTracker {
  record: (action: ProtectedAction, count: number, at?: number) => void
  /** the warning this next operation would cause, counting itself */
  check: (action: ProtectedAction, count: number, at?: number) => string | undefined
  clear: () => void
}

export function createActivityTracker(rules: UnusualRule[] = UNUSUAL_RULES): ActivityTracker {
  const log: { action: ProtectedAction; count: number; at: number }[] = []
  const longest = Math.max(...rules.map((r) => r.windowMs))
  const prune = (now: number) => {
    while (log.length && now - log[0]!.at > longest) log.shift()
  }
  return {
    record(action, count, at = Date.now()) {
      prune(at)
      log.push({ action, count, at })
    },
    check(action, count, at = Date.now()) {
      prune(at)
      for (const r of rules) {
        if (r.action !== action) continue
        const hits = log.filter((e) => e.action === action && at - e.at <= r.windowMs)
        const ops = hits.length + 1
        const total = hits.reduce((n, e) => n + e.count, 0) + count
        if ((r.maxOps && ops >= r.maxOps) || (r.maxCount && total >= r.maxCount)) return `Unusual activity: ${r.message(ops, total)}`
      }
      return undefined
    },
    clear() {
      log.length = 0
    },
  }
}

/** The app-wide tracker (one per browser tab). */
export const activityTracker = createActivityTracker()
