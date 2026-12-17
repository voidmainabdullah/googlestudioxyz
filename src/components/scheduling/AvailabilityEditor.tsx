import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type { BookingProfile } from '#/scheduling/types'
import { DEFAULT_WEEKLY, type DateOverride, type WeeklyRule } from '#/scheduling/slots'
import { COMMON_TIME_ZONES, browserTimeZone, hmToMinutes } from '#/scheduling/tz'
import { Button } from '#/components/ui/Button'
import { Checkbox, Field, Input, NumberInput, Select, Switch } from '#/components/ui/controls'
import { DatePicker, TimePicker } from '#/components/ui/DatePicker'

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const ORDER = [1, 2, 3, 4, 5, 6, 0]

export function defaultProfile(email: string): BookingProfile {
  const base = (email.split('@')[0] ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return {
    slug: base.length >= 3 ? base.slice(0, 40) : `meet-${Math.random().toString(36).slice(2, 8)}`, displayName: '', timezone: browserTimeZone(),
    weekly: DEFAULT_WEEKLY, overrides: [], minNoticeMinutes: 240, maxWindowDays: 60, bufferBefore: 0, bufferAfter: 0, slotInterval: null, dailyLimit: null, enabled: true,
  }
}

/** Problems a save would be rejected for, so they show next to the fields instead of as a server error. */
export function availabilityProblems(p: BookingProfile): string[] {
  const out: string[] = []
  if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(p.slug)) out.push('The link name must be 3–40 lowercase letters, numbers or dashes.')
  const bad = (a: string, b: string) => !a || !b || hmToMinutes(b) <= hmToMinutes(a)
  if (p.weekly.some((r) => bad(r.start, r.end))) out.push('Each weekly window needs an end time after its start time.')
  if (p.overrides.some((o) => o.intervals.some((r) => bad(r.start, r.end)))) out.push('Each date override window needs an end time after its start time.')
  if (!p.weekly.length && !p.overrides.some((o) => o.intervals.length)) out.push('Add at least one available window.')
  return out
}

export function AvailabilityEditor({ value, onChange, onSave, saving, origin }: { value: BookingProfile; onChange: (p: BookingProfile) => void; onSave: () => void; saving: boolean; origin: string }) {
  const [overrideDate, setOverrideDate] = useState('')
  const set = (patch: Partial<BookingProfile>) => onChange({ ...value, ...patch })
  const setDay = (day: number, rules: WeeklyRule[]) => set({ weekly: [...value.weekly.filter((r) => r.day !== day), ...rules].sort((a, b) => a.day - b.day || a.start.localeCompare(b.start)) })
  const setOverride = (date: string, o: DateOverride | null) => set({ overrides: [...value.overrides.filter((x) => x.date !== date), ...(o ? [o] : [])].sort((a, b) => a.date.localeCompare(b.date)) })
  const zones = [...new Set([value.timezone, browserTimeZone(), ...COMMON_TIME_ZONES])]
  const problems = availabilityProblems(value)

  return (
    <div className="space-y-6">
      <section className="grid gap-4 rounded-xl border border-line bg-surface p-5 md:grid-cols-2">
        <Field label="Booking link" hint={`${origin}/book/${value.slug || '…'}`}>
          <Input value={value.slug} onChange={(e) => set({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} maxLength={40} aria-label="Link name" />
        </Field>
        <Field label="Name shown to invitees">
          <Input value={value.displayName} onChange={(e) => set({ displayName: e.target.value })} placeholder="Your name or team" maxLength={120} />
        </Field>
        <Field label="Your time zone" hint="Availability below is in this zone; invitees see times in their own.">
          <Select value={value.timezone} onChange={(e) => set({ timezone: e.target.value })} searchable items={zones.map((z) => ({ value: z, label: z.replace(/_/g, ' ') }))} />
        </Field>
        <div className="flex items-end pb-1.5"><Switch checked={value.enabled} onChange={(v) => set({ enabled: v })} label="Booking page is live" /></div>
      </section>

      <section className="rounded-xl border border-line bg-surface p-5">
        <h3 className="text-sm font-medium">Weekly hours</h3>
        <p className="mt-0.5 mb-4 text-[13px] text-muted">When people can book you in a normal week.</p>
        <div className="divide-y divide-line">
          {ORDER.map((day) => {
            const rules = value.weekly.filter((r) => r.day === day)
            return (
              <div key={day} className="flex flex-wrap items-start gap-3 py-2.5">
                <div className="w-36 pt-1.5"><Checkbox checked={rules.length > 0} onChange={(on) => setDay(day, on ? [{ day, start: '09:00', end: '17:00' }] : [])} label={DAYS[day]} /></div>
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  {rules.length === 0 && <span className="pt-1.5 text-[13px] text-muted">Unavailable</span>}
                  {rules.map((r, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <TimePicker value={r.start} onChange={(v) => setDay(day, rules.map((x, j) => (j === i ? { ...x, start: v } : x)))} step={15} clearable={false} className="w-32" aria-label={`${DAYS[day]} from`} />
                      <span className="text-muted">–</span>
                      <TimePicker value={r.end} onChange={(v) => setDay(day, rules.map((x, j) => (j === i ? { ...x, end: v } : x)))} step={15} clearable={false} className="w-32" aria-label={`${DAYS[day]} to`} />
                      <button type="button" aria-label="Remove window" onClick={() => setDay(day, rules.filter((_, j) => j !== i))} className="grid size-8 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-danger"><Trash2 size={14} /></button>
                    </div>
                  ))}
                </div>
                <button type="button" aria-label={`Add a window on ${DAYS[day]}`} onClick={() => { const last = rules[rules.length - 1]; const start = last ? last.end : '09:00'; const m = Math.min(hmToMinutes(start) + 60, 23 * 60 + 45); setDay(day, [...rules, { day, start, end: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` }]) }} className="grid size-8 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-fg"><Plus size={14} /></button>
              </div>
            )
          })}
        </div>
      </section>

      <section className="rounded-xl border border-line bg-surface p-5">
        <h3 className="text-sm font-medium">Date overrides</h3>
        <p className="mt-0.5 mb-4 text-[13px] text-muted">Different hours on specific dates, or a day off.</p>
        <div className="mb-3 flex items-center gap-2">
          <DatePicker value={overrideDate} onChange={setOverrideDate} className="w-48" aria-label="Override date" />
          <Button disabled={!overrideDate || value.overrides.some((o) => o.date === overrideDate)} onClick={() => { setOverride(overrideDate, { date: overrideDate, intervals: [] }); setOverrideDate('') }}><Plus size={14} />Add date</Button>
        </div>
        {value.overrides.length === 0 && <p className="text-[13px] text-muted">No overrides.</p>}
        <div className="divide-y divide-line">
          {value.overrides.map((o) => (
            <div key={o.date} className="flex flex-wrap items-start gap-3 py-2.5">
              <div className="w-36 pt-1.5 text-[13px] font-medium">{o.date}</div>
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                {o.intervals.length === 0 && <span className="pt-1.5 text-[13px] text-muted">Unavailable all day</span>}
                {o.intervals.map((r, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <TimePicker value={r.start} onChange={(v) => setOverride(o.date, { ...o, intervals: o.intervals.map((x, j) => (j === i ? { ...x, start: v } : x)) })} step={15} clearable={false} className="w-32" aria-label="From" />
                    <span className="text-muted">–</span>
                    <TimePicker value={r.end} onChange={(v) => setOverride(o.date, { ...o, intervals: o.intervals.map((x, j) => (j === i ? { ...x, end: v } : x)) })} step={15} clearable={false} className="w-32" aria-label="To" />
                    <button type="button" aria-label="Remove window" onClick={() => setOverride(o.date, { ...o, intervals: o.intervals.filter((_, j) => j !== i) })} className="grid size-8 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-danger"><Trash2 size={14} /></button>
                  </div>
                ))}
                <button type="button" onClick={() => setOverride(o.date, { ...o, intervals: [...o.intervals, { start: '09:00', end: '12:00' }] })} className="self-start text-[12px] font-medium text-link hover:underline">Add hours</button>
              </div>
              <button type="button" aria-label={`Remove override ${o.date}`} onClick={() => setOverride(o.date, null)} className="grid size-8 place-items-center rounded-lg text-muted hover:bg-subtle hover:text-danger"><Trash2 size={14} /></button>
            </div>
          ))}
        </div>
      </section>

      <section className="grid gap-4 rounded-xl border border-line bg-surface p-5 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Minimum notice" hint="Minutes before a slot that it stops being bookable."><NumberInput value={value.minNoticeMinutes} onChange={(v) => set({ minNoticeMinutes: v === '' ? 0 : v })} min={0} max={43200} step={15} suffix="min" /></Field>
        <Field label="Booking window" hint="How far ahead people can book."><NumberInput value={value.maxWindowDays} onChange={(v) => set({ maxWindowDays: v === '' ? 1 : v })} min={1} max={365} suffix="days" /></Field>
        <Field label="Max bookings per day" hint="Empty for no limit."><NumberInput value={value.dailyLimit ?? ''} onChange={(v) => set({ dailyLimit: v === '' ? null : v })} min={1} max={50} /></Field>
        <Field label="Buffer before" hint="Free time kept before each meeting."><NumberInput value={value.bufferBefore} onChange={(v) => set({ bufferBefore: v === '' ? 0 : v })} min={0} max={240} step={5} suffix="min" /></Field>
        <Field label="Buffer after" hint="Free time kept after each meeting."><NumberInput value={value.bufferAfter} onChange={(v) => set({ bufferAfter: v === '' ? 0 : v })} min={0} max={240} step={5} suffix="min" /></Field>
        <Field label="Start times every" hint="Empty to use the meeting length."><NumberInput value={value.slotInterval ?? ''} onChange={(v) => set({ slotInterval: v === '' ? null : v })} min={5} max={240} step={5} suffix="min" /></Field>
      </section>

      <div className="flex flex-wrap items-center justify-end gap-3">
        {problems.length > 0 && <p className="text-[13px] text-danger">{problems[0]}</p>}
        <Button variant="primary" disabled={saving || problems.length > 0} onClick={onSave}>{saving ? 'Saving…' : 'Save availability'}</Button>
      </div>
    </div>
  )
}
