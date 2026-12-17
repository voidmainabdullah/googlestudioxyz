import type { ReactNode } from 'react'
import { api } from '#/lib/api'
import { cn } from '#/utils/id'

export interface PlanRow {
  id: string; slug: string; display_name: string; description: string; is_active: boolean; is_free: boolean; is_enterprise: boolean; show_on_pricing: boolean; subscribable: boolean
  monthly_price_cents: number | null; annual_price_cents: number | null; currency: string; monthly_credits: number; credits_roll_over: boolean; storage_bytes: number
  provider_plan_id_monthly: string | null; provider_plan_id_yearly: string | null; enterprise_info: string; sort_order: number
}
export interface FeatureRow { key: string; label: string; description: string; category: string; supports_limit: boolean; sort_order: number }
export interface PlanFeatureRow { plan_id: string; feature_key: string; mode: 'free' | 'premium' | 'disabled' | 'limited'; limit_value: number | null }
export interface PlanLimitRow { plan_id: string; limit_key: string; value: number | null }
export interface CostRow { action_key: string; label: string; description: string; feature_key: string | null; credits: number; is_active: boolean }
export interface FreeSettings { enabled: boolean; recurring_enabled: boolean; credits_per_grant: number; interval_hours: number; duration_days: number; expire_unused: boolean; expiry_hours: number }
export interface PricingPageRow { headline: string; subheadline: string; monthly_label: string; yearly_label: string; yearly_note: string; footer_note: string; recommended_plan_id: string | null; published_at: string | null }
export interface PlanDisplayRow { plan_id: string; subtitle: string; description: string; price_display_text: string | null; billing_note: string; badge_text: string; cta_text: string; visible: boolean; highlighted: boolean; custom_info: string; features: { icon: string; label: string; highlight: boolean }[] }

export interface OwnerConfig {
  plans: PlanRow[]; features: FeatureRow[]; planFeatures: PlanFeatureRow[]; planLimits: PlanLimitRow[]; costs: CostRow[]
  freeSettings: FreeSettings | null; pricingPage: PricingPageRow | null; planDisplay: PlanDisplayRow[]
  /** unpublished: the saved pricing draft differs from what /pricing shows (prices and credits are live and never need publishing) */
  pricingStatus?: { publishedAt: string | null; unpublished: boolean }
}

export const ownerGet = <T = any>(resource: string) => api<T>(`/api/owner/${resource}`)
export const ownerPut = <T = any>(resource: string, body: unknown) => api<T>(`/api/owner/${resource}`, { method: 'PUT', body })
export const ownerPost = <T = any>(resource: string, body: unknown = {}) => api<T>(`/api/owner/${resource}`, { method: 'POST', body })

export function SectionHeader({ title, description, actions, readOnly }: { title: string; description?: string; actions?: ReactNode; readOnly?: boolean }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          {readOnly && <span className="rounded-md border border-line bg-subtle px-1.5 py-0.5 text-[11px] font-medium text-muted">Read-only</span>}
        </div>
        {description && <p className="mt-0.5 max-w-2xl text-[13px] text-muted">{description}</p>}
      </div>
      {actions && <div className={cn('flex flex-wrap items-center gap-2')}>{actions}</div>}
    </div>
  )
}

export const GIB = 1024 ** 3
