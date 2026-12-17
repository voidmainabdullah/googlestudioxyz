import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cn } from '#/utils/id'
import { Icon } from './Icon'
import { Tooltip } from './Tooltip'

export type ButtonVariant = 'primary' | 'secondary' | 'neutral' | 'ghost' | 'danger' | 'soft'
export type ButtonSize = 'xs' | 'sm' | 'md'

/** The main action of a screen. Its size is fixed (h-9 / px-3.5 / text-sm) except at `xs`. */
const PRIMARY = 'border border-[#1C64F2] bg-gradient-to-b from-[#2B7FFF] to-[#155DFC] text-white shadow-[inset_0_1px_0_0_rgba(255,255,255,0.35),0_1px_2px_rgba(0,0,0,0.4)] hover:brightness-110 active:translate-y-[0.5px]'
const PRIMARY_SIZE = 'h-9 px-3.5 text-sm gap-2'

const NEUTRAL = 'border border-[#E4E4E7] bg-white text-[#18181B] shadow-[0_1px_2px_rgba(0,0,0,0.25)] hover:bg-[#F4F4F5] active:translate-y-[0.5px]'

const variants: Record<ButtonVariant, string> = {
  primary: PRIMARY,
  neutral: NEUTRAL,
  // secondary used to be orange; it now looks like every other normal button
  secondary: NEUTRAL,
  ghost: 'text-muted hover:bg-subtle hover:text-fg',
  soft: 'bg-subtle text-fg hover:bg-line',
  danger: 'bg-danger text-white hover:brightness-110',
}
const sizes: Record<ButtonSize, string> = {
  xs: 'h-7 px-2 text-xs gap-1',
  sm: 'h-8 px-3 text-[13px] gap-1.5',
  md: 'h-9 px-4 text-sm gap-2',
}

/** Button classes for elements that only look like a button (links, labels). */
export function buttonClass(variant: ButtonVariant = 'neutral', size: ButtonSize = 'sm', className?: string) {
  return cn(
    'inline-flex shrink-0 items-center justify-center rounded-lg font-medium whitespace-nowrap transition disabled:cursor-not-allowed disabled:opacity-50',
    variants[variant],
    variant === 'primary' && size !== 'xs' ? PRIMARY_SIZE : sizes[size],
    className,
  )
}

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary: blue main action · secondary and neutral (default): the normal white button */
  variant?: ButtonVariant
  size?: ButtonSize
  icon?: string
  iconRight?: ReactNode
}

export const Button = forwardRef<HTMLButtonElement, Props>(function Button({ variant = 'neutral', size = 'sm', icon, iconRight, className, children, type = 'button', ...rest }, ref) {
  return (
    <button ref={ref} type={type} className={buttonClass(variant, size, className)} {...rest}>
      {icon && <Icon name={icon} size={size === 'md' || (variant === 'primary' && size !== 'xs') ? 16 : 14} />}
      {children}
      {iconRight}
    </button>
  )
})

export function IconButton({ icon, label, onClick, className, active, disabled, size = 16, danger }: { icon: string; label: string; onClick?: (e: React.MouseEvent) => void; className?: string; active?: boolean; disabled?: boolean; size?: number; danger?: boolean }) {
  return (
    <Tooltip label={label}>
      <button
        type="button"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
        className={cn(
          'inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted transition hover:bg-subtle hover:text-fg disabled:opacity-40',
          active && 'bg-subtle text-fg',
          danger && 'hover:bg-danger/10 hover:text-danger',
          className,
        )}
      >
        <Icon name={icon} size={size} />
      </button>
    </Tooltip>
  )
}
