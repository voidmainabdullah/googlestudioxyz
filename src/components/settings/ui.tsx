import type { ReactNode } from 'react'
import { cn } from '#/utils/id'

/** A group heading in a settings pane: a title with a quiet line of description under it. */
export function SettingsHeading({ title, description, action, className }: { title: string; description?: string; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('mt-8 mb-3 flex items-end justify-between gap-3 first:mt-0', className)}>
      <div className="min-w-0">
        <h2 className="text-[17px] font-semibold tracking-tight">{title}</h2>
        {description && <p className="mt-0.5 text-[13px] text-muted">{description}</p>}
      </div>
      {action}
    </div>
  )
}

/** A rounded, bordered card whose children are rows separated by hairlines. */
export function SettingsCard({ children, className, danger }: { children: ReactNode; className?: string; danger?: boolean }) {
  return <div className={cn('divide-y divide-line rounded-2xl border bg-surface', danger ? 'border-danger/40' : 'border-line', className)}>{children}</div>
}

/** One row: the title and what it does on the left, the control on the right (it drops under the text on a phone). */
export function SettingsRow({ title, description, children, className }: { title: ReactNode; description?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6', className)}>
      <div className="min-w-0 flex-1">
        <div className="text-[14px] font-medium">{title}</div>
        {description && <div className="mt-0.5 text-[13px] leading-snug text-muted">{description}</div>}
      </div>
      {children !== undefined && <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">{children}</div>}
    </div>
  )
}

/** A card that holds free-form content (a form, a list) rather than title/control rows. */
export function SettingsPanel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('rounded-2xl border border-line bg-surface p-5', className)}>{children}</div>
}
