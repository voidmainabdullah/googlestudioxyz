import { create } from 'zustand'
import { api, ApiFailure } from '#/lib/api'
import type { FeatureCell } from '#/lib/entitlements'

export interface AccountPlan {
  id: string
  slug: string
  display_name: string
  is_free: boolean
  is_enterprise: boolean
  monthly_credits: number
  storage_bytes: number
  monthly_price_cents: number | null
  annual_price_cents: number | null
}
export interface Wallet {
  balance: number
  reserved: number
  available: number
  lifetime_granted: number
  lifetime_consumed: number
  upcoming_expirations: { expires_at: string; amount: number }[]
}
export interface ActionCost { action_key: string; label: string; credits: number; feature_key?: string | null; description?: string | null }
export interface AccountData {
  user: { id: string; email: string | null }
  isOwner: boolean
  plan: AccountPlan
  features: Record<string, FeatureCell>
  limits: Record<string, number | null>
  subscription: { id: string; status: string; billing_interval: 'monthly' | 'yearly'; current_period_end: string | null; cancel_at_period_end: boolean; provider: string | null } | null
  manageUrl: string | null
  wallet: Wallet
  storage: { used_bytes: number; limit_bytes: number; remaining_bytes: number }
  costs: ActionCost[]
}

type Status = 'idle' | 'loading' | 'ready' | 'setup_required' | 'error'
interface State {
  status: Status
  data?: AccountData
  missing: string[]
  error?: string
  refresh: () => Promise<void>
  /** is this feature switched on for the current plan? Unknown while the account is still loading (so nothing flashes away). */
  can: (featureKey: string) => boolean
  costOf: (actionKey: string) => number | undefined
}

let inflight: Promise<void> | null = null

export const useAccountStore = create<State>((set, get) => ({
  status: 'idle',
  missing: [],
  refresh: () =>
    (inflight ??= (async () => {
      if (!get().data) set({ status: 'loading' })
      try {
        const data = await api<AccountData & { ok: true }>('/api/account')
        set({ status: 'ready', data, missing: [], error: undefined })
      } catch (e) {
        if (e instanceof ApiFailure && e.setupRequired) set({ status: 'setup_required', missing: (e.data.missing as string[]) ?? [], error: e.message })
        else set({ status: get().data ? 'ready' : 'error', error: e instanceof Error ? e.message : 'Could not load your account.' })
      } finally {
        inflight = null
      }
    })()),
  can: (key) => {
    const d = get().data
    if (!d) return true
    const c = d.features[key]
    return !!c && c.mode !== 'disabled'
  },
  costOf: (key) => get().data?.costs.find((c) => c.action_key === key)?.credits,
}))
