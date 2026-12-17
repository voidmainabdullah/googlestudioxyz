import { Field, Switch } from '#/components/ui/controls'
import { Card, Notice } from '#/components/ui/misc'
import { DEFAULT_FREE_CREDIT_CONFIG, freeGrantSchedule, totalFreeCredits } from '#/lib/creditSchedule'
import type { FreeForm } from './draft'
import { useOwner } from './OwnerDraft'
import { SectionActions } from './SaveBar'
import { SectionHeader } from './shared'
import { NumField, ProblemList } from './ui'

/** Free Forever credit grants: how many, how often, for how long. The database clock decides when a grant is due. */
export function FreeCreditsSection() {
  const o = useOwner()
  const s = o.draft.free
  const set = (p: Partial<FreeForm>) => o.update((d) => ({ ...d, free: { ...d.free, ...p } }))
  const change = o.changes.find((c) => c.id === 'free:settings')
  const preview = { ...DEFAULT_FREE_CREDIT_CONFIG, enabled: s.enabled, recurringEnabled: s.recurringEnabled, creditsPerGrant: s.creditsPerGrant, intervalHours: Math.max(1, s.intervalHours), durationDays: s.durationDays, expireUnused: s.expireUnused, expiryHours: Math.max(1, s.expiryHours) }
  const sched = freeGrantSchedule(preview, 'preview', new Date(0))

  return (
    <div>
      <SectionHeader title="Free plan credits" description="Credits given to Free Forever accounts. Applies to grants from now on (including users who have not claimed yet); credits already granted are not changed." actions={<SectionActions section="free" />} />
      <Card className="max-w-3xl space-y-5 p-5">
        <div className="grid gap-3 sm:grid-cols-2">
          <Switch checked={s.enabled} onChange={(v) => set({ enabled: v })} label="Free credits enabled" />
          <Switch checked={s.recurringEnabled} onChange={(v) => set({ recurringEnabled: v })} label="Recurring free credits" />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Credits per grant"><NumField aria-label="Credits per grant" value={s.creditsPerGrant} max={100000} onChange={(v) => set({ creditsPerGrant: v ?? 0 })} /></Field>
          <Field label="Every (hours)"><NumField aria-label="Hours between grants" value={s.intervalHours} max={8760} onChange={(v) => set({ intervalHours: v ?? 0 })} /></Field>
          <Field label="For (days from sign-up)"><NumField aria-label="Days of free grants" value={s.durationDays} max={365} onChange={(v) => set({ durationDays: v ?? 0 })} /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="pt-1"><Switch checked={s.expireUnused} onChange={(v) => set({ expireUnused: v })} label="Unused free credits expire" /></div>
          <Field label="Expire after (hours)"><NumField aria-label="Hours until free credits expire" value={s.expiryHours} max={87600} disabled={!s.expireUnused} onChange={(v) => set({ expiryHours: v ?? 0 })} /></Field>
        </div>
        <Notice>
          {s.enabled
            ? <>Each new account receives <strong>{sched.length}</strong> grant{sched.length === 1 ? '' : 's'} of {s.creditsPerGrant} credit{s.creditsPerGrant === 1 ? '' : 's'} (at sign-up{sched.length > 1 ? `, then every ${s.intervalHours} hours` : ''}): up to <strong>{totalFreeCredits(preview)}</strong> credits in total. {s.expireUnused ? `Unused credits expire after ${s.expiryHours} hours.` : 'They do not expire.'}</>
            : 'Free credits are switched off: new accounts start with none.'}
        </Notice>
        <ProblemList problems={change?.problems ?? []} />
      </Card>
    </div>
  )
}
