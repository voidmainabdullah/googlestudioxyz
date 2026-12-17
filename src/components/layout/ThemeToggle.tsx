import { Monitor, Moon, Sun } from 'lucide-react'
import { cn } from '#/utils/id'
import { Menu } from '#/components/ui/Popover'
import { useTheme, type ThemePref } from '#/stores/themeStore'

const CHOICES: { id: ThemePref; label: string; icon: string }[] = [
  { id: 'light', label: 'Light', icon: 'Sun' },
  { id: 'dark', label: 'Dark', icon: 'Moon' },
  { id: 'system', label: 'System', icon: 'Monitor' },
]

/** Light / Dark / System in a small menu (the navbar's theme button). The choice is saved in this browser and applied before the first paint. */
export function ThemeMenu({ className }: { className?: string }) {
  const pref = useTheme((s) => s.pref)
  const resolved = useTheme((s) => s.resolved)
  const setPref = useTheme((s) => s.setPref)
  return (
    <Menu
      width={170}
      label="Theme"
      items={CHOICES.map((c) => ({ label: c.label, icon: c.icon, checked: pref === c.id, onClick: () => setPref(c.id) }))}
      trigger={({ toggle, ref, open }) => (
        <button ref={ref} type="button" onClick={toggle} aria-label="Theme" aria-expanded={open} title={`Theme: ${pref}`} className={cn('ui-motion flex size-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface hover:text-fg', open && 'bg-surface text-fg', className)}>
          {pref === 'system' ? <Monitor size={16} aria-hidden /> : resolved === 'dark' ? <Moon size={16} aria-hidden /> : <Sun size={16} aria-hidden />}
        </button>
      )}
    />
  )
}

/** Small sun / moon switch: flips between the light and dark theme and remembers the choice in this browser. */
export function ThemeToggle({ className }: { className?: string }) {
  const resolved = useTheme((s) => s.resolved)
  const toggle = useTheme((s) => s.toggle)
  const next = resolved === 'dark' ? 'light' : 'dark'
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg text-muted transition hover:bg-surface hover:text-fg', className)}
    >
      {resolved === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
    </button>
  )
}
