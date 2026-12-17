import { useEffect, useState } from 'react'
import { AlertTriangle, ShieldAlert } from 'lucide-react'
import { Modal } from '#/components/ui/Modal'
import { Button } from '#/components/ui/Button'
import { Checkbox, Input } from '#/components/ui/controls'
import { cn } from '#/utils/id'
import { settleSensitive, useSensitiveConfirm, type SensitiveConfirmOptions } from './confirmStore'

/**
 * The confirmation for sensitive actions: what will happen (impact summary), an unusual-activity warning when there is
 * one, and for permanent actions a typed confirmation plus an "I understand" tick. Usable on its own (controlled) or
 * through `confirmSensitive()` with ProtectionHost mounted.
 */
export function ConfirmSensitiveAction({ open, options, onConfirm, onCancel }: { open: boolean; options: SensitiveConfirmOptions; onConfirm: () => void; onCancel: () => void }) {
  const { title, reason, impact = [], warning, permanent, confirmLabel, severity } = options
  const word = options.requireText ?? 'DELETE'
  const [typed, setTyped] = useState('')
  const [understood, setUnderstood] = useState(false)
  useEffect(() => {
    if (open) {
      setTyped('')
      setUnderstood(false)
    }
  }, [open, title])
  const blocked = permanent ? typed.trim() !== word || !understood : false
  const danger = permanent || severity === 'critical' || severity === 'warning'
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      size="sm"
      footer={
        <>
          <Button data-autofocus="" onClick={onCancel}>Cancel</Button>
          <Button variant={danger ? 'danger' : 'primary'} disabled={blocked} onClick={onConfirm}>{confirmLabel ?? 'Continue'}</Button>
        </>
      }
    >
      <div className="space-y-3 text-[13px]">
        {reason && (
          <p className="flex items-start gap-2 text-muted">
            <ShieldAlert size={16} aria-hidden className={cn('mt-0.5 shrink-0', danger ? 'text-danger' : 'text-warning')} />
            <span>{reason}.</span>
          </p>
        )}
        {impact.length > 0 && (
          <section aria-label="What this changes" className="rounded-lg border border-line bg-subtle/50">
            <h3 className="border-b border-line px-3 py-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase">Impact</h3>
            <ul className="divide-y divide-line">
              {impact.map((l, i) => (
                <li key={i} className="flex items-center justify-between gap-3 px-3 py-1.5">
                  <span className={cn(l.tone === 'danger' && 'text-danger', l.tone === 'warning' && 'text-warning')}>{l.label}</span>
                  {l.value && <span className="font-medium tabular-nums">{l.value}</span>}
                </li>
              ))}
            </ul>
          </section>
        )}
        {warning && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2">
            <AlertTriangle size={15} aria-hidden className="mt-0.5 shrink-0 text-warning" />
            <span>{warning} Admins are notified.</span>
          </div>
        )}
        {permanent && (
          <div className="space-y-2 rounded-lg border border-danger/30 bg-danger/5 p-3">
            <Checkbox checked={understood} onChange={setUnderstood} label="I understand this cannot be undone" />
            <label className="block space-y-1">
              <span>Type <strong>{word}</strong> to confirm</span>
              <Input value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !blocked && onConfirm()} aria-label={`Type ${word} to confirm`} autoComplete="off" />
            </label>
          </div>
        )}
      </div>
    </Modal>
  )
}

/** Mount once (AppBoot does): renders whatever `confirmSensitive()` asked for. */
export function ProtectionHost() {
  const pending = useSensitiveConfirm((s) => s.pending)
  if (!pending) return null
  return <ConfirmSensitiveAction open options={pending} onConfirm={() => settleSensitive(true)} onCancel={() => settleSensitive(false)} />
}
