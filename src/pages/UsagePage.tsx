import { format, formatDistanceToNowStrict } from 'date-fns'
import { Link } from '@tanstack/react-router'
import { Page } from '#/components/layout/Page'
import { Badge, Card, EmptyState, PageHeader } from '#/components/ui/misc'
import { Loadable, useApiData } from '#/lib/useApiData'
import type { ActionCost, Wallet } from '#/stores/accountStore'
import { cn } from '#/utils/id'

interface Tx { id: string; type: string; amount: number; balance_after: number; source: string | null; reason: string | null; created_at: string }
interface Usage { id: string; action_key: string; status: string; credits_charged: number; created_at: string }
interface PlanAllowance { name: string; monthlyCredits: number; dailyAiOperations: number | null; usedToday: number }
interface CreditsData { wallet: Wallet; transactions: Tx[]; usage: Usage[]; costs: ActionCost[]; plan?: PlanAllowance }

const TYPE_LABEL: Record<string, string> = { grant: 'Granted', consume: 'Used', refund: 'Refunded', expire: 'Expired', adjust: 'Adjusted', reserve: 'Reserved', release: 'Released' }

function Stat({ label, value, hint, strong }: { label: string; value: string | number; hint?: string; strong?: boolean }) {
  return (
    <Card className="p-4">
      <div className="text-xs text-muted">{label}</div>
      <div className={cn('mt-1 text-2xl font-semibold tracking-tight tabular-nums', strong && 'text-primary')}>{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-2">{hint}</div>}
    </Card>
  )
}

/** Credits: what is available, what was used, what is about to expire, what each AI action costs, and the full history. */
export function UsagePage() {
  const q = useApiData<CreditsData & { ok: true }>('/api/credits')
  return (
    <Page title="Usage & credits">
      <PageHeader title="Usage & credits" icon="Coins" description="Credits pay for AI work in Genius. You are only charged when an action succeeds." actions={<Link to="/billing" className="text-[13px] font-medium text-link hover:underline">Plans & billing</Link>} />
      <Loadable q={q}>
        {(d) => {
          const w = d.wallet
          return (
            <div className="space-y-5">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Stat label="Available" value={w.available} strong hint={w.reserved > 0 ? `${w.reserved} held for work in progress` : 'Ready to use'} />
                <Stat label="Balance" value={w.balance} hint="Including credits held for work in progress" />
                <Stat label="Used so far" value={w.lifetime_consumed} />
                <Stat label="Received so far" value={w.lifetime_granted} />
                {d.plan && <Stat label={`${d.plan.name} plan: AI actions today`} value={d.plan.dailyAiOperations === null ? `${d.plan.usedToday}` : `${d.plan.usedToday} / ${d.plan.dailyAiOperations}`} hint={d.plan.dailyAiOperations === null ? 'No daily limit on your plan' : d.plan.usedToday >= d.plan.dailyAiOperations ? 'Daily limit reached: resets at midnight UTC' : `${d.plan.dailyAiOperations - d.plan.usedToday} left today · resets at midnight UTC`} />}
                {d.plan && d.plan.monthlyCredits > 0 && <Stat label={`${d.plan.name} plan: monthly credits`} value={d.plan.monthlyCredits.toLocaleString()} hint="Added with each successful payment" />}
              </div>

              <div className="grid gap-5 lg:grid-cols-2">
                <Card className="p-5">
                  <h2 className="mb-3 text-[15px] font-semibold">What things cost</h2>
                  {d.costs.length === 0 ? <p className="text-[13px] text-muted">No costs are published yet.</p> : (
                    <ul className="divide-y divide-line">
                      {d.costs.map((c) => (
                        <li key={c.action_key} className="flex items-center gap-3 py-2.5 text-[13px]">
                          <span className="min-w-0 flex-1"><span className="block font-medium">{c.label}</span>{c.description && <span className="block text-xs text-muted">{c.description}</span>}</span>
                          <Badge>{c.credits} credit{c.credits === 1 ? '' : 's'}</Badge>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
                <Card className="p-5">
                  <h2 className="mb-3 text-[15px] font-semibold">Upcoming expirations</h2>
                  {w.upcoming_expirations.length === 0 ? <p className="text-[13px] text-muted">None of your credits are set to expire.</p> : (
                    <ul className="divide-y divide-line">
                      {w.upcoming_expirations.map((e, i) => (
                        <li key={i} className="flex items-center justify-between py-2.5 text-[13px]">
                          <span>{e.amount} credit{e.amount === 1 ? '' : 's'}</span>
                          <span className="text-muted">expire {format(new Date(e.expires_at), 'MMM d, HH:mm')} ({formatDistanceToNowStrict(new Date(e.expires_at), { addSuffix: true })})</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              </div>

              <Card className="p-5">
                <h2 className="mb-3 text-[15px] font-semibold">History</h2>
                {d.transactions.length === 0 ? <EmptyState icon="Coins" title="No activity yet" description="Grants and usage will appear here." /> : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[13px]">
                      <thead className="text-xs text-muted"><tr><th className="py-2 pr-3 font-medium">When</th><th className="py-2 pr-3 font-medium">What</th><th className="py-2 pr-3 font-medium">Note</th><th className="py-2 pr-3 text-right font-medium">Credits</th><th className="py-2 text-right font-medium">Balance</th></tr></thead>
                      <tbody className="divide-y divide-line">
                        {d.transactions.map((t) => (
                          <tr key={t.id}>
                            <td className="py-2 pr-3 whitespace-nowrap text-muted">{format(new Date(t.created_at), 'MMM d, HH:mm')}</td>
                            <td className="py-2 pr-3">{TYPE_LABEL[t.type] ?? t.type}</td>
                            <td className="max-w-[18rem] truncate py-2 pr-3 text-muted">{t.reason || t.source || ''}</td>
                            <td className={cn('py-2 pr-3 text-right font-medium tabular-nums', t.amount > 0 ? 'text-success' : t.amount < 0 ? 'text-fg' : 'text-muted')}>{t.amount > 0 ? `+${t.amount}` : t.amount}</td>
                            <td className="py-2 text-right text-muted tabular-nums">{t.balance_after}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>

              {d.usage.length > 0 && (
                <Card className="p-5">
                  <h2 className="mb-3 text-[15px] font-semibold">Recent AI actions</h2>
                  <ul className="divide-y divide-line">
                    {d.usage.map((u) => (
                      <li key={u.id} className="flex items-center gap-3 py-2 text-[13px]">
                        <span className="flex-1">{d.costs.find((c) => c.action_key === u.action_key)?.label ?? u.action_key}</span>
                        <span className="text-xs text-muted">{u.status}</span>
                        <span className="w-16 text-right tabular-nums text-muted">{u.credits_charged} cr</span>
                        <span className="w-28 text-right text-xs text-muted-2">{format(new Date(u.created_at), 'MMM d, HH:mm')}</span>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </div>
          )
        }}
      </Loadable>
    </Page>
  )
}
