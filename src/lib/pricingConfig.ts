import { z } from 'zod'
import { formatBytes } from './storageQuota'

/** Icons a pricing row can use (lucide-react component names). The owner editor and the public page both read this list. */
export const PRICING_ICONS = ['Check', 'Sparkles', 'HardDrive', 'Wand2', 'Bot', 'Zap', 'Shield', 'Headphones', 'Infinity', 'Star', 'Lock', 'BarChart3', 'Rocket', 'Globe', 'Layers', 'Users', 'Clock', 'Heart'] as const
export type PricingIcon = (typeof PRICING_ICONS)[number]

export const FeatureRow = z.object({
  icon: z.string().max(40).default('Check'),
  label: z.string().trim().min(1).max(160),
  highlight: z.boolean().default(false),
})
export type FeatureRowT = z.infer<typeof FeatureRow>

export const PlanDisplayInput = z.object({
  planId: z.string().uuid(),
  subtitle: z.string().max(160).default(''),
  description: z.string().max(500).default(''),
  priceDisplayText: z.string().max(60).nullable().default(null),
  billingNote: z.string().max(160).default(''),
  badgeText: z.string().max(40).default(''),
  ctaText: z.string().max(40).default('Get started'),
  visible: z.boolean().default(true),
  highlighted: z.boolean().default(false),
  customInfo: z.string().max(600).default(''),
  features: z.array(FeatureRow).max(40).default([]),
})
export type PlanDisplayInputT = z.infer<typeof PlanDisplayInput>

export const PricingPageInput = z.object({
  headline: z.string().trim().min(1).max(120),
  subheadline: z.string().max(300).default(''),
  monthlyLabel: z.string().trim().min(1).max(30).default('Monthly'),
  yearlyLabel: z.string().trim().min(1).max(30).default('Yearly'),
  yearlyNote: z.string().trim().min(1).max(60).default('Billed yearly'),
  footerNote: z.string().max(400).default(''),
  recommendedPlanId: z.string().uuid().nullable().default(null),
})
export type PricingPageInputT = z.infer<typeof PricingPageInput>

/** What the public /pricing page renders (a published snapshot, or the live draft when nothing was published yet). */
export interface PricingCard {
  planId: string
  slug: string
  name: string
  subtitle: string
  description: string
  monthlyPriceCents: number | null
  annualPriceCents: number | null
  currency: string
  priceDisplayText: string | null
  billingNote: string
  badgeText: string
  ctaText: string
  highlighted: boolean
  recommended: boolean
  customInfo: string
  isFree: boolean
  isEnterprise: boolean
  subscribable: boolean
  features: FeatureRowT[]
}

export interface PricingSnapshot {
  headline: string
  subheadline: string
  monthlyLabel: string
  yearlyLabel: string
  yearlyNote: string
  footerNote: string
  cards: PricingCard[]
  publishedAt: string | null
}

/**
 * Live values a feature row can mention. A row written as "{credits} credits every month" is rendered from the plan's SAVED
 * monthly_credits at read time, so changing the plan's credits changes the pricing page (published or not) without anyone
 * re-typing text. Limit keys (plan_limits) work too: "{daily_ai_operations} AI actions a day".
 */
export interface PlanFacts {
  credits: number
  storageBytes: number
  limits: Record<string, number | null>
  free: { creditsPerGrant: number; intervalHours: number; durationDays: number }
}

/** The built-in tokens (limit keys are added by the editor from the plan's own limits). */
export const PRICING_TOKENS: { token: string; label: string }[] = [
  { token: 'credits', label: 'Monthly credits of this plan' },
  { token: 'storage', label: 'Storage of this plan' },
  { token: 'free_credits', label: 'Credits per free grant' },
  { token: 'free_every', label: 'Free grant interval (day / N hours)' },
  { token: 'free_days', label: 'Days the free grants last' },
]

const TOKEN_RE = /\{([a-z][a-z0-9_]{0,48})\}/g
const num = (n: number) => n.toLocaleString('en-US')

export function resolveFeatureLabel(label: string, facts: PlanFacts): string {
  return label.replace(TOKEN_RE, (whole, key: string) => {
    switch (key) {
      case 'credits':
        return num(facts.credits)
      case 'storage':
        return formatBytes(facts.storageBytes)
      case 'free_credits':
        return num(facts.free.creditsPerGrant)
      case 'free_days':
        return num(facts.free.durationDays)
      case 'free_every': {
        const h = facts.free.intervalHours
        return h === 24 ? 'day' : h > 24 && h % 24 === 0 ? `${h / 24} days` : h === 1 ? 'hour' : `${h} hours`
      }
      default: {
        if (!Object.prototype.hasOwnProperty.call(facts.limits, key)) return whole
        const v = facts.limits[key]
        return v === null || v === undefined ? 'unlimited' : num(v)
      }
    }
  })
}

/** Move one item (drag and drop result) without mutating the input. */
export function reorder<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list]
  const next = [...list]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item as T)
  return next
}
