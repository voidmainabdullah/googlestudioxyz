import { create } from 'zustand'
import type { Severity } from './policy'

export interface ImpactLine {
  label: string
  value?: string
  tone?: 'default' | 'warning' | 'danger'
}

export interface SensitiveConfirmOptions {
  title: string
  /** why this is asked ("Moves 12 records to the trash at once") */
  reason?: string
  impact?: ImpactLine[]
  /** unusual-activity warning shown above the buttons */
  warning?: string
  /** cannot be undone: asks for a typed confirmation and an "I understand" tick */
  permanent?: boolean
  /** the text to type for a permanent action (default DELETE) */
  requireText?: string
  confirmLabel?: string
  severity?: Severity
}

interface PendingConfirm extends SensitiveConfirmOptions {
  resolve: (ok: boolean) => void
}

export const useSensitiveConfirm = create<{ pending: PendingConfirm | null }>(() => ({ pending: null }))

/** Opens the sensitive-action dialog (mounted once by ProtectionHost). Resolves true only when the person confirms. */
export function confirmSensitive(o: SensitiveConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    useSensitiveConfirm.getState().pending?.resolve(false)
    useSensitiveConfirm.setState({ pending: { ...o, resolve } })
  })
}

export function settleSensitive(ok: boolean) {
  const p = useSensitiveConfirm.getState().pending
  useSensitiveConfirm.setState({ pending: null })
  p?.resolve(ok)
}
