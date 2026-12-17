import { useState } from 'react'
import { priceDisplay, yearlySavingPercent, type Interval } from '#/lib/pricingDisplay'
import type { PricingCard, PricingSnapshot } from '#/lib/pricingConfig'
import { cn } from '#/utils/id'
import { PricingIconView } from './pricingIcons'

export interface CardAction {
  label: string
  disabled?: boolean
  /** the reason a button is disabled, shown as a small note under it */
  note?: string
  href?: string
  onClick?: () => void
  busy?: boolean
}

/** Monthly / yearly switch. Yearly always says it is billed yearly. */
export function IntervalToggle({ value, onChange, snapshot }: { value: Interval; onChange: (v: Interval) => void; snapshot: Pick<PricingSnapshot, 'monthlyLabel' | 'yearlyLabel' | 'yearlyNote' | 'cards'> }) {
  const best = Math.max(0, ...snapshot.cards.map((c) => yearlySavingPercent(c.monthlyPriceCents, c.annualPriceCents)))
  const opt = (v: Interval, label: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={value === v}
      onClick={() => onChange(v)}
      className={cn('rounded-full px-4 py-1.5 text-[13px] font-medium transition', value === v ? 'bg-fg text-app shadow-sm' : 'text-muted hover:text-fg')}
    >
      {label}
    </button>
  )
  return (
    <div className="flex flex-col items-center gap-2">
      <div role="radiogroup" aria-label="Billing interval" className="inline-flex rounded-full border border-line bg-surface p-1">
        {opt('monthly', snapshot.monthlyLabel)}
        {opt('yearly', snapshot.yearlyLabel)}
      </div>
      <p className="text-xs text-muted" aria-live="polite">{value === 'yearly' ? `${snapshot.yearlyNote}: one payment per year${best > 0 ? `, save up to ${best}%` : ''}.` : 'Billed every month.'}</p>
    </div>
  )
}

export function PricingCardView({ card, interval, action, current }: { card: PricingCard; interval: Interval; action: CardAction | null; current?: boolean }) {
  const dark = card.highlighted || card.recommended
  const d = priceDisplay(card, interval)
  // a custom price text must never hide how a yearly plan is billed
  const billing = d.billing || priceDisplay({ ...card, priceDisplayText: null }, interval).billing
  const showBilling = !card.isFree && !card.isEnterprise && billing
  const link = /^(https?:\/\/\S+|\S+@\S+\.\S+)$/.exec(card.customInfo.trim())?.[0]
  return (
    <article
      className={cn('relative flex flex-col rounded-2xl border p-6', dark ? 'border-slate-900 bg-slate-900 text-white shadow-[0_20px_50px_-20px_rgb(15_23_42/0.6)]' : 'border-line bg-surface')}
      aria-label={`${card.name} plan`}
      data-plan={card.slug}
    >
      {(card.badgeText || current) && (
        <span className={cn('absolute -top-3 left-6 rounded-full px-3 py-0.5 text-[11px] font-semibold', current ? 'bg-success text-white' : 'bg-primary text-white')}>{current ? 'Current plan' : card.badgeText}</span>
      )}
      <h3 className="text-base font-semibold">{card.name}</h3>
      {card.subtitle && <p className={cn('mt-0.5 text-[13px]', dark ? 'text-slate-300' : 'text-muted')}>{card.subtitle}</p>}
      <div className="mt-5 flex items-baseline gap-1.5">
        <span className="text-4xl font-semibold tracking-tight">{d.main}</span>
        {d.suffix && <span className={cn('text-[13px]', dark ? 'text-slate-300' : 'text-muted')}>{d.suffix}</span>}
      </div>
      <p className={cn('mt-1 min-h-5 text-[13px]', dark ? 'text-slate-300' : 'text-muted', showBilling && interval === 'yearly' && 'font-medium')}>{showBilling ? billing : card.billingNote}</p>
      {card.description && <p className={cn('mt-3 text-[13px] leading-relaxed', dark ? 'text-slate-300' : 'text-muted')}>{card.description}</p>}

      <div className="mt-5">
        {action?.href ? (
          <a href={action.href} className={cn('flex h-10 w-full items-center justify-center rounded-lg text-sm font-medium transition', dark ? 'bg-white text-slate-900 hover:bg-slate-100' : 'bg-primary text-white hover:bg-primary-strong')}>{action.label}</a>
        ) : action ? (
          <button
            type="button"
            disabled={action.disabled || action.busy}
            onClick={action.onClick}
            className={cn('flex h-10 w-full items-center justify-center rounded-lg text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-60', dark ? 'bg-white text-slate-900 hover:bg-slate-100' : 'bg-primary text-white hover:bg-primary-strong', action.disabled && !dark && 'bg-subtle text-muted hover:bg-subtle')}
          >
            {action.busy ? 'Opening checkout…' : action.label}
          </button>
        ) : null}
        {action?.note && <p className={cn('mt-1.5 text-center text-xs', dark ? 'text-slate-400' : 'text-muted-2')}>{action.note}</p>}
      </div>

      {card.isEnterprise && card.customInfo && !link && <p className={cn('mt-4 text-[13px]', dark ? 'text-slate-300' : 'text-muted')}>{card.customInfo}</p>}

      <ul className="mt-5 space-y-2.5 border-t pt-5 text-[13px]" style={{ borderColor: dark ? 'rgb(255 255 255 / 0.14)' : 'var(--line)' }}>
        {card.features.map((f, i) => (
          <li key={i} className={cn('flex items-start gap-2.5', f.highlight && 'font-semibold')}>
            <PricingIconView name={f.icon} size={16} className={cn('mt-0.5 shrink-0', dark ? 'text-indigo-300' : 'text-primary')} />
            <span>{f.label}</span>
          </li>
        ))}
      </ul>
    </article>
  )
}

/** The grid of plan cards with its interval toggle. The page decides what each card's button does. */
export function PricingGrid({ snapshot, actionFor, currentPlanId, interval: controlled, onInterval }: { snapshot: PricingSnapshot; actionFor: (card: PricingCard, interval: Interval) => CardAction | null; currentPlanId?: string; interval?: Interval; onInterval?: (v: Interval) => void }) {
  const [local, setLocal] = useState<Interval>('monthly')
  const interval = controlled ?? local
  const set = onInterval ?? setLocal
  const cols = snapshot.cards.length >= 4 ? 'lg:grid-cols-4' : snapshot.cards.length === 3 ? 'lg:grid-cols-3' : 'lg:grid-cols-2'
  return (
    <div className="space-y-8">
      <IntervalToggle value={interval} onChange={set} snapshot={snapshot} />
      {snapshot.cards.length === 0 ? (
        <p className="text-center text-[13px] text-muted">No plans are published yet.</p>
      ) : (
        <div className={cn('grid gap-5 sm:grid-cols-2', cols)}>
          {snapshot.cards.map((c) => <PricingCardView key={c.planId} card={c} interval={interval} current={currentPlanId === c.planId} action={actionFor(c, interval)} />)}
        </div>
      )}
      {snapshot.footerNote && <p className="mx-auto max-w-2xl text-center text-xs text-muted">{snapshot.footerNote}</p>}
    </div>
  )
}
