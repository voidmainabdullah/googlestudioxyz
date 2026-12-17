import { Button } from '#/components/ui/Button'
import { Badge, Card } from '#/components/ui/misc'
import { Loadable, useApiData } from '#/lib/useApiData'
import { ConfigHealthStrip } from './config/Panels'
import { SectionHeader } from './shared'

interface AiHealth {
  memory: { configured: boolean; migrated: boolean | null; enabled: boolean; reason?: string; checkedAt?: string }
  last24h: { requests: number; cacheHitRate: number; avgLatencyMs: number; byOutcome: Record<string, number>; byRoute: Record<string, number>; avgStageMs: Record<string, number>; injectionFlags: number; usage?: { byModel: Record<string, { requests: number; tokensIn: number; tokensOut: number }> } } | null
  embeddings: { configured: boolean; model: string; dimensions: number }
  gateway: { spentTokensThisHour: number }
  metrics: {
    since: string
    stages: { stage: string; count: number; avgMs: number; p95Ms: number }[]
    cache: { layer: string; hits: number; misses: number; hitRate: number }[]
    counters: Record<string, number>
    models: Record<string, number>
  }
}

const pct = (x: number) => `${Math.round(x * 100)}%`

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-lg font-semibold">{value}</div>
      {hint && <div className="mt-0.5 text-[11px] text-muted">{hint}</div>}
    </div>
  )
}

function Rows({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <Card>
      <div className="border-b border-line px-4 py-2.5 text-[13px] font-medium">{title}</div>
      {rows.length === 0 ? <div className="px-4 py-3 text-xs text-muted">No data yet.</div> : (
        <ul className="divide-y divide-line text-[13px]">
          {rows.map(([k, v]) => <li key={k} className="flex justify-between px-4 py-2"><span className="text-muted">{k}</span><span className="font-medium tabular-nums">{v}</span></li>)}
        </ul>
      )}
    </Card>
  )
}

/** Read-only: health of the AI memory/retrieval pipeline. Live counters are per server isolate; "last 24 h" comes from ai_audit_log. */
export function AiHealthSection() {
  const q = useApiData<AiHealth>('/api/owner/ai-health')
  return (
    <div>
      <SectionHeader readOnly title="AI pipeline" description="Memory, retrieval, caches and model calls. Counts and timings only; no conversation content is shown here." actions={<Button size="sm" icon="RefreshCw" onClick={q.reload}>Refresh</Button>} />
      <Loadable q={q}>
        {(d) => (
          <div className="grid gap-4">
            <ConfigHealthStrip />
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <Badge>{d.memory.enabled ? 'Durable memory: on' : 'Durable memory: off'}</Badge>
              <Badge>{d.embeddings.configured ? `Embeddings: ${d.embeddings.model} (${d.embeddings.dimensions})` : 'Embeddings: off (no GEMINI_API_KEY)'}</Badge>
              {d.memory.reason && <span className="text-xs text-muted">{d.memory.reason}</span>}
            </div>
            {d.last24h && (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Stat label="Requests (24 h)" value={String(d.last24h.requests)} />
                <Stat label="Answer cache hit rate (24 h)" value={pct(d.last24h.cacheHitRate)} />
                <Stat label="Avg model latency (24 h)" value={`${d.last24h.avgLatencyMs} ms`} />
                <Stat label="Injection attempts flagged (24 h)" value={String(d.last24h.injectionFlags)} />
              </div>
            )}
            <div className="grid gap-4 md:grid-cols-2">
              <Rows title="Latency by stage (this isolate)" rows={d.metrics.stages.map((s) => [s.stage, `${s.avgMs} ms avg · ${s.p95Ms} ms p95 · ${s.count}×`])} />
              <Rows title="Cache layers (this isolate)" rows={d.metrics.cache.map((c) => [c.layer, `${pct(c.hitRate)} (${c.hits} hits / ${c.misses} misses)`])} />
              <Rows title="Routes and counters (this isolate)" rows={Object.entries(d.metrics.counters).sort().map(([k, v]) => [k, String(v)])} />
              <Rows title="Models that answered (this isolate)" rows={Object.entries(d.metrics.models).map(([k, v]) => [k, String(v)])} />
              {d.last24h && <Rows title="Avg stage time (24 h)" rows={Object.entries(d.last24h.avgStageMs).map(([k, v]) => [k, `${v} ms`])} />}
              {d.last24h?.usage && <Rows title="Model usage, all servers (24 h)" rows={Object.entries(d.last24h.usage.byModel).map(([k, v]) => [k, `${v.requests} calls · ${v.tokensIn} in / ${v.tokensOut} out tokens`])} />}
              {d.last24h && <Rows title="Outcomes (24 h)" rows={Object.entries(d.last24h.byOutcome).map(([k, v]) => [k, String(v)])} />}
            </div>
          </div>
        )}
      </Loadable>
    </div>
  )
}
