import { Check, Info } from 'lucide-react'
import type { OperatePlan } from '#/genius/service/operate'
import { Button } from '#/components/ui/Button'
import { Icon } from '#/components/ui/Icon'
import { cn } from '#/utils/id'

/** One review for everything an instruction will do: new records, before and after for changes, records going to the trash, the exact email. */
export function OperateCard({ plan, busy, onConfirm, onCancel }: { plan: OperatePlan; busy?: boolean; onConfirm: () => void; onCancel: () => void }) {
  const done = plan.status === 'done'
  const blocked = !plan.permission.allowed || plan.steps.length === 0
  const hasDelete = plan.steps.some((s) => s.kind === 'delete')
  const hasEmail = plan.steps.some((s) => s.kind === 'email' || s.kind === 'email_automation')
  const hasMeeting = plan.steps.some((s) => s.kind === 'meeting')
  return (
    <div className="scroll-thin h-full overflow-y-auto p-4 sm:p-6" data-testid="operate-card">
      <div className="mx-auto w-full max-w-[860px] space-y-4">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-subtle"><Icon name="ListChecks" size={17} className="text-link" /></span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-medium">{plan.steps.length} step{plan.steps.length === 1 ? '' : 's'} to review</h2>
              <span className={cn('rounded-full border px-2 py-0.5 text-[11px] font-medium', done ? 'border-success/40 text-success' : 'border-line text-muted')}>{done ? 'Applied' : 'Draft · nothing done yet'}</span>
            </div>
            <p className="mt-1 text-[13px] text-muted">{plan.summary}</p>
          </div>
        </div>
        {plan.steps.map((s, i) => (
          <div key={i} className="rounded-xl border border-line p-3 text-[13px]" data-testid={`operate-step-${s.kind}`}>
            {s.kind === 'add' && (
              <>
                <p className="font-medium">Add {s.rows.length} record{s.rows.length === 1 ? '' : 's'} to {s.moduleName}</p>
                <ul className="mt-2 space-y-1">{s.rows.slice(0, 20).map((r, j) => <li key={j} className="text-muted">{r.lines.map((l) => `${l.label}: ${l.value}`).join(' · ')}</li>)}</ul>
              </>
            )}
            {s.kind === 'update' && (
              <>
                <p className="font-medium">Change {s.targets.length} record{s.targets.length === 1 ? '' : 's'} in {s.moduleName}</p>
                <div className="mt-2 overflow-x-auto rounded-lg border border-line">
                  <table className="w-full text-left"><thead><tr className="border-b border-line"><th className="section-label px-3 py-2 font-medium">Record</th><th className="section-label px-3 py-2 font-medium">Field</th><th className="section-label px-3 py-2 font-medium">Before</th><th className="section-label px-3 py-2 font-medium">After</th></tr></thead>
                    <tbody>{s.targets.flatMap((t) => t.changes.map((c) => <tr key={`${t.recordId}-${c.fieldId}`} className="border-b border-line last:border-0"><td className="px-3 py-2 font-medium">{t.title}</td><td className="px-3 py-2">{c.label}</td><td className="px-3 py-2 text-muted">{c.before}</td><td className="px-3 py-2">{c.after}</td></tr>))}</tbody></table>
                </div>
              </>
            )}
            {s.kind === 'delete' && (
              <>
                <p className="font-medium text-danger">Delete {s.targets.length} record{s.targets.length === 1 ? '' : 's'} from {s.moduleName}</p>
                <ul className="mt-2 space-y-1">{s.targets.map((t) => <li key={t.recordId}>{t.title}</li>)}</ul>
                <p className="mt-2 text-xs text-muted">They go to the trash and can be restored from there.</p>
              </>
            )}
            {s.kind === 'meeting' && (
              <>
                <p className="font-medium">Schedule a {s.provider === 'zoom' ? 'Zoom' : s.provider === 'google_meet' ? 'Google Meet' : 'video'} meeting</p>
                <p className="mt-2"><b>{s.title}</b> · {s.startLocal.replace('T', ' ')} ({s.timezone}) · {s.durationMinutes} min</p>
                <p className="mt-1 text-muted">Invitation to {s.attendee}{s.provider ? '' : '. I will use whichever of Google Meet or Zoom is connected.'}</p>
              </>
            )}
            {s.kind === 'email_automation' && (
              <>
                <p className="font-medium">Email automation “{s.ruleName}”</p>
                <p className="mt-1 text-muted">Runs when a record is created in {s.moduleName}.{s.createModule ? ` The module ${s.moduleName} does not exist, so it will be created with Name, Email and Status.` : s.addEmailField ? ` ${s.moduleName} has no email field, so one will be added.` : ''}</p>
                <p className="mt-2"><b>Subject:</b> {s.subject}</p>
                <p className="mt-1 whitespace-pre-wrap text-muted">{s.body}</p>
                <p className="mt-2 text-xs text-muted">After saving, I add a test record with your own sign-in email and check that the email was sent.</p>
              </>
            )}
            {s.kind === 'email' && (
              <>
                <p className="font-medium">Send an email to {s.to}</p>
                <p className="mt-2"><b>Subject:</b> {s.subject}</p>
                <p className="mt-1 whitespace-pre-wrap text-muted">{s.body}</p>
              </>
            )}
          </div>
        ))}
        {hasEmail && !done && <p className="text-xs text-muted">The email is sent from your configured sender address. It leaves your account the moment you press Confirm.</p>}
        {plan.notes.length > 0 && <ul className="space-y-1 text-[13px] text-muted">{plan.notes.slice(0, 6).map((n, i) => <li key={i}>{n}</li>)}</ul>}
        {plan.problems.length > 0 && <div role="alert" className="flex items-start gap-2 rounded-xl border border-line bg-surface p-3 text-[13px]" data-testid="operate-skipped"><Info size={15} className="mt-0.5 shrink-0 text-muted" /><div><p className="font-medium">{plan.steps.length ? 'Not included in this plan' : 'Nothing could be done'}</p><ul className="mt-1 space-y-1 text-muted">{plan.problems.slice(0, 6).map((p, i) => <li key={i}>{p}</li>)}</ul></div></div>}
        {!plan.permission.allowed && <div role="alert" className="flex items-start gap-2 rounded-xl border border-line bg-surface p-3 text-[13px]"><Info size={15} className="mt-0.5 shrink-0 text-muted" /><span>{plan.permission.message}</span></div>}
        {plan.results && <ul className="space-y-1 text-[13px]">{plan.results.map((r, i) => <li key={i} className={r.ok && r.verified ? 'text-success' : 'text-danger'}>{r.ok && r.verified ? '✓' : '✗'} {r.detail}</li>)}</ul>}
        <div className="flex flex-wrap items-center gap-2 pb-2">
          {done ? <span className="flex items-center gap-1.5 text-[13px] text-success"><Check size={15} />Applied.</span> : (
            <>
              <Button variant={hasDelete ? 'danger' : 'primary'} size="md" icon="Check" onClick={onConfirm} disabled={blocked || busy}>{hasDelete ? 'Confirm and delete' : hasMeeting ? 'Confirm and schedule' : hasEmail ? 'Confirm and run' : 'Confirm'}</Button>
              <Button size="md" variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
