import { useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { Icon } from '#/components/ui/Icon'
import { cn } from '#/utils/id'

/** One linked section on a record page: header with icon, count and actions; collapsible body. */
export function SectionCard({ id, title, icon, count, actions, children, defaultOpen = true, className }: { id?: string; title: string; icon: string; count?: number; actions?: ReactNode; children: ReactNode; defaultOpen?: boolean; className?: string }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section id={id} className={cn('rounded-xl border border-line bg-surface', className)}>
      <header className="flex items-center gap-2 px-4 py-2.5">
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <ChevronDown size={14} className={cn('shrink-0 text-muted transition-transform', !open && '-rotate-90')} />
          <Icon name={icon} size={15} colorful />
          <h3 className="truncate text-[13px] font-semibold">{title}</h3>
          {count !== undefined && <span className="rounded-full bg-subtle px-1.5 text-[11px] font-medium text-muted tabular-nums">{count}</span>}
        </button>
        {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
      </header>
      {open && <div className="border-t border-line px-4 py-3">{children}</div>}
    </section>
  )
}

/** A clickable row inside a section. */
export function SectionRow({ icon, color, title, meta, right, onClick }: { icon?: ReactNode; color?: string; title: ReactNode; meta?: ReactNode; right?: ReactNode; onClick?: () => void }) {
  const body = (
    <>
      {icon && <span className="flex size-7 shrink-0 items-center justify-center rounded-lg" style={color ? { background: `color-mix(in srgb, ${color} 14%, transparent)`, color } : undefined}>{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">{title}</span>
        {meta && <span className="block truncate text-xs text-muted">{meta}</span>}
      </span>
      {right && <span className="flex shrink-0 items-center gap-2 text-[13px]">{right}</span>}
    </>
  )
  return (
    <li>
      {onClick ? (
        <button type="button" onClick={onClick} className="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-subtle">{body}</button>
      ) : (
        <div className="flex w-full items-center gap-3 rounded-lg px-2 py-1.5">{body}</div>
      )}
    </li>
  )
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="py-1 text-[13px] text-muted">{children}</p>
