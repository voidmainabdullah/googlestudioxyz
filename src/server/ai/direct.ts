import type { RouteDecision } from './router'

/**
 * crm_lookup without a model: the router already knows which read-only tool answers the request, so the reply is a fixed
 * sentence plus that one tool call. The call still goes through the safe-tool gate like any model-proposed call.
 */
export interface DirectPlan {
  content: string
  call: { name: string; arguments: string }
}

export function directLookup(d: RouteDecision): DirectPlan | null {
  if (d.route !== 'crm_lookup' || !d.lookup) return null
  const l = d.lookup
  switch (l.tool) {
    case 'list_records':
      return { content: `Here are the latest ${l.limit} records in “${l.module}”.`, call: { name: 'list_records', arguments: JSON.stringify({ module: l.module, limit: l.limit }) } }
    case 'list_modules':
      return { content: 'Here are the modules in this workspace.', call: { name: 'list_modules', arguments: '{}' } }
    case 'get_credit_balance':
      return { content: 'Checking your credit balance.', call: { name: 'get_credit_balance', arguments: '{}' } }
    case 'get_storage_usage':
      return { content: 'Checking your storage usage.', call: { name: 'get_storage_usage', arguments: '{}' } }
    case 'list_files':
      return { content: 'Here are your uploaded files.', call: { name: 'list_files', arguments: '{}' } }
  }
}

const bytes = (n: number) => {
  if (!Number.isFinite(n) || n < 0) return '0 B'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = n
  while (v >= 1024 && i < u.length - 1) (v /= 1024), i++
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`
}

/** The answer sentence for a server tool's real result (never claims more than the result says). */
export function formatServerResult(tool: string, result: unknown): string | null {
  const r = result as Record<string, unknown> | null
  if (!r || typeof r !== 'object') return null
  if (tool === 'get_credit_balance' && typeof r.available === 'number') {
    const reserved = typeof r.reserved === 'number' && r.reserved > 0 ? ` (${r.reserved} reserved for tasks in progress)` : ''
    return `You have ${r.available} credit${r.available === 1 ? '' : 's'} available${reserved}.`
  }
  if (tool === 'get_storage_usage' && typeof r.used_bytes === 'number' && typeof r.limit_bytes === 'number') {
    return `You are using ${bytes(r.used_bytes)} of ${bytes(r.limit_bytes)} (${bytes(Math.max(0, r.limit_bytes - r.used_bytes))} left).`
  }
  if (tool === 'list_files' && Array.isArray(result)) {
    const files = result as { name?: string }[]
    if (!files.length) return 'You have not uploaded any files yet.'
    const names = files.slice(0, 5).map((f) => `“${String(f.name ?? '').slice(0, 80)}”`).join(', ')
    return `You have ${files.length}${files.length >= 20 ? '+' : ''} file${files.length === 1 ? '' : 's'}: ${names}${files.length > 5 ? ', …' : ''}.`
  }
  return null
}
