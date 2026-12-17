import { useState } from 'react'
import { Button } from '#/components/ui/Button'
import { Segmented } from '#/components/ui/misc'
import { Loadable, useApiData } from '#/lib/useApiData'
import { AiPanel, EnvPanel, HealthPanel, HistoryPanel, WhopPanel } from './config/Panels'
import { CONFIG_PATH, type ConfigList } from './config/shared'
import { SectionHeader } from './shared'

type Sub = 'ai' | 'whop' | 'env' | 'history' | 'health'
const SUBS: { id: Sub; label: string; icon: string }[] = [
  { id: 'ai', label: 'AI configuration', icon: 'Sparkles' },
  { id: 'whop', label: 'Whop integration', icon: 'Store' },
  { id: 'env', label: 'Environment variables', icon: 'KeyRound' },
  { id: 'history', label: 'History', icon: 'History' },
  { id: 'health', label: 'Provider health', icon: 'Activity' },
]

/**
 * Runtime configuration: Gemini, Whop and every other setting the server reads. Each change is saved, tested and activated on the
 * server (owner-only, encrypted); this page never holds a stored secret, only "configured / version / last test".
 */
export function ConfigSection() {
  const [sub, setSub] = useState<Sub>('ai')
  const q = useApiData<ConfigList>(CONFIG_PATH)
  return (
    <div>
      <SectionHeader
        title="Configuration"
        description="Manage AI and Whop credentials and settings without editing code or redeploying. Secrets are encrypted on the server and never shown again after saving; every change is versioned and can be rolled back."
        actions={<Button size="sm" icon="RefreshCw" onClick={q.reload}>Refresh</Button>}
      />
      <div className="mb-4 overflow-x-auto"><Segmented options={SUBS} value={sub} onChange={setSub} /></div>
      {sub === 'history' ? <HistoryPanel /> : (
        <Loadable q={q}>
          {(d) => (
            <>
              {sub === 'ai' && <AiPanel data={d} onChanged={q.reload} />}
              {sub === 'whop' && <WhopPanel data={d} onChanged={q.reload} />}
              {sub === 'env' && <EnvPanel data={d} onChanged={q.reload} />}
              {sub === 'health' && <HealthPanel data={d} />}
            </>
          )}
        </Loadable>
      )}
    </div>
  )
}
