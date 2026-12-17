import { Icon } from './Icon'
import { cn } from '#/utils/id'

/** Neutral state for anything that needs a server setting that has not been provided yet. It names the variable; it never pretends it worked. */
export function SetupRequired({ missing, title = 'Setup required', children, className }: { missing: string[]; title?: string; children?: React.ReactNode; className?: string }) {
  return (
    <div role="status" className={cn('rounded-xl border border-line bg-surface p-5', className)}>
      <div className="flex items-start gap-3">
        <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-subtle text-muted"><Icon name="Settings" size={16} /></span>
        <div className="min-w-0 text-[13px]">
          <h2 className="text-sm font-medium">{title}</h2>
          <p className="mt-1 text-muted">
            {children ?? 'This part of Zedue needs a connection that has not been set up yet.'}
            {missing.length > 0 && (
              <>
                {' '}Missing: {missing.map((m, i) => <span key={m}>{i > 0 && ', '}<code className="rounded bg-subtle px-1 py-0.5 font-mono text-[12px] text-fg">{m}</code></span>)}.
              </>
            )}
          </p>
          <p className="mt-1.5 text-xs text-muted-2">The owner can find the steps in <code className="font-mono">docs/SETUP.md</code>.</p>
        </div>
      </div>
    </div>
  )
}
