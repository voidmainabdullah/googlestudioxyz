import { useCallback, useRef, useState, type ReactNode } from 'react'
import { FloatingPanel } from './Floating'

export { Menu, MenuList, ContextMenu, DropdownMenu, type MenuItem } from './Menu'

interface PopoverProps {
  trigger: (p: { open: boolean; toggle: () => void; ref: React.RefObject<HTMLButtonElement | null> }) => ReactNode
  children: (close: () => void) => ReactNode
  align?: 'left' | 'right'
  width?: number
  className?: string
  /** a bottom sheet on phones instead of a floating panel */
  sheet?: boolean
  label?: string
}

/** Portal-based popover that never gets clipped by overflow containers; fades in, flips above when short of room, closes on Escape or an outside press. */
export function Popover({ trigger, children, align = 'left', width, className, sheet = false, label }: PopoverProps) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement | null>(null)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      {trigger({ open, toggle: () => setOpen((o) => !o), ref })}
      <FloatingPanel anchor={ref} open={open} onClose={close} align={align} width={width} className={className} sheet={sheet} label={label}>
        {children(close)}
      </FloatingPanel>
    </>
  )
}
