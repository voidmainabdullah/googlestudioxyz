import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, CalendarCheck, Clock, MapPin, Video } from 'lucide-react'
import { ApiFailure } from '#/lib/api'
import { publicPost, type BookResponse, type ManageResponse, type PublicBookingView, type SlotsResponse } from '#/scheduling/client'
import { LOCATION_LABEL, type PublicBookingPage as PageData } from '#/scheduling/types'
import type { Slot } from '#/scheduling/slots'
import { browserTimeZone, formatInZone, wallParts } from '#/scheduling/tz'
import { Button } from '#/components/ui/Button'
import { Field, Input, Textarea } from '#/components/ui/controls'
import { Notice, Skeleton, Spinner } from '#/components/ui/misc'

type PageType = PageData['types'][number]
const WINDOW_DAYS = 14

async function publicGet<T>(path: string): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, { cache: 'no-store' })
  } catch {
    throw new ApiFailure(0, 'network', 'Could not reach the server. Check your connection and try again.')
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, any>
  if (!res.ok || data.ok === false) throw new ApiFailure(res.status, String(data.code ?? 'error'), String(data.message ?? 'Something went wrong. Please try again.'), data)
  return data as T
}

const msg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-bg px-4 py-10 text-fg">
      <div className="mx-auto max-w-2xl rounded-xl border border-line bg-surface p-6 shadow-pop">{children}</div>
    </div>
  )
}

function Summary({ b, tz }: { b: PublicBookingView; tz: string }) {
  return (
    <div className="space-y-1.5 rounded-lg border border-line p-4 text-[14px]">
      <div className="font-semibold">{b.title}</div>
      <div className="flex items-center gap-2 text-muted"><Clock size={14} />{formatInZone(new Date(b.start), tz)} ({tz})</div>
      {b.location !== 'none' && <div className="flex items-center gap-2 text-muted"><MapPin size={14} />{LOCATION_LABEL[b.location]}{b.locationDetail ? ` · ${b.locationDetail}` : ''}</div>}
      {b.joinUrl && b.status === 'confirmed' && <div className="flex items-center gap-2"><Video size={14} /><a className="text-link hover:underline" href={b.joinUrl} target="_blank" rel="noreferrer">Join link</a>{b.passcode ? <span className="text-muted">· passcode {b.passcode}</span> : null}</div>}
      <div className="text-muted">With {b.hostName}</div>
    </div>
  )
}

/** Groups slots by the invitee's calendar day. */
function byDay(slots: Slot[], tz: string): [string, Slot[]][] {
  const map = new Map<string, Slot[]>()
  for (const s of slots) {
    const ymd = wallParts(new Date(s.start), tz).ymd
    map.set(ymd, [...(map.get(ymd) ?? []), s])
  }
  return [...map.entries()]
}

function SlotPicker({ slug, type, duration, tz, maxWindowDays, onPick }: { slug: string; type: PageType; duration: number; tz: string; maxWindowDays: number; onPick: (s: Slot) => void }) {
  const [offset, setOffset] = useState(0)
  const [slots, setSlots] = useState<Slot[] | null>(null)
  const [error, setError] = useState('')
  const [day, setDay] = useState('')

  useEffect(() => {
    let live = true
    setSlots(null)
    setError('')
    const from = new Date(Date.now() + offset * 86400000)
    const to = new Date(from.getTime() + WINDOW_DAYS * 86400000)
    publicGet<SlotsResponse & { ok: true }>(`/api/booking/slots/${encodeURIComponent(slug)}/${encodeURIComponent(type.slug)}?from=${from.toISOString()}&to=${to.toISOString()}&duration=${duration}`)
      .then((r) => { if (live) setSlots(r.slots) })
      .catch((e) => { if (live) setError(msg(e)) })
    return () => { live = false }
  }, [slug, type.slug, duration, offset])

  const days = useMemo(() => (slots ? byDay(slots, tz) : []), [slots, tz])
  useEffect(() => {
    if (days.length && !days.some(([d]) => d === day)) setDay(days[0]![0])
  }, [days, day])
  const daySlots = days.find(([d]) => d === day)?.[1] ?? []

  if (error) return <Notice tone="danger">{error}</Notice>
  if (!slots) return <div className="space-y-2"><Skeleton className="h-10" /><Skeleton className="h-40" /></div>
  return (
    <div className="space-y-4">
      {days.length === 0 ? (
        <Notice>No open times in these {WINDOW_DAYS} days.</Notice>
      ) : (
        <div className="flex flex-wrap gap-2">
          {days.map(([d, list]) => (
            <button key={d} type="button" onClick={() => setDay(d)} className={`rounded-md border px-3 py-2 text-[13px] ${d === day ? 'border-accent bg-accent/10 font-medium' : 'border-line hover:bg-subtle'}`}>
              {formatInZone(new Date(list[0]!.start), tz, { weekday: 'short', month: 'short', day: 'numeric' })}
            </button>
          ))}
        </div>
      )}
      {daySlots.length > 0 && (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {daySlots.map((s) => (
            <Button key={s.start} onClick={() => onPick(s)}>{formatInZone(new Date(s.start), tz, { hour: 'numeric', minute: '2-digit' })}</Button>
          ))}
        </div>
      )}
      <div className="flex justify-between">
        <Button variant="ghost" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - WINDOW_DAYS))}>Earlier</Button>
        <Button variant="ghost" disabled={offset + WINDOW_DAYS >= maxWindowDays} onClick={() => setOffset(offset + WINDOW_DAYS)}>Later dates</Button>
      </div>
    </div>
  )
}

/** The host's public booking page, /book/<slug>. Works signed out. */
export function PublicBookingPage({ slug }: { slug: string }) {
  const tz = browserTimeZone()
  const [page, setPage] = useState<PageData | null>(null)
  const [error, setError] = useState('')
  const [type, setType] = useState<PageType | null>(null)
  const [duration, setDuration] = useState(0)
  const [slot, setSlot] = useState<Slot | null>(null)
  const [form, setForm] = useState({ name: '', email: '', phone: '', company: '', notes: '' })
  const [sending, setSending] = useState(false)
  const [done, setDone] = useState<BookResponse | null>(null)

  useEffect(() => {
    publicGet<{ page: PageData }>(`/api/booking/page/${encodeURIComponent(slug)}`).then((r) => {
      setPage(r.page)
      if (r.page.types.length === 1) { setType(r.page.types[0]!); setDuration(r.page.types[0]!.durationMinutes) }
    }).catch((e) => setError(msg(e)))
  }, [slug])

  const submit = async () => {
    if (!type || !slot) return
    if (!form.name.trim() || !form.email.trim()) return setError('Enter your name and email.')
    setSending(true)
    setError('')
    try {
      setDone(await publicPost<BookResponse>('/api/booking/book', { slug, type: type.slug, start: slot.start, duration, timezone: tz, ...form }))
    } catch (e) {
      setError(msg(e))
      if (e instanceof ApiFailure && e.status === 409) setSlot(null)
    } finally {
      setSending(false)
    }
  }

  if (error && !page) return <Shell><Notice tone="danger">{error}</Notice></Shell>
  if (!page) return <Shell><Skeleton className="h-8" /><Skeleton className="mt-3 h-40" /></Shell>
  if (done) {
    return (
      <Shell>
        <div className="mb-4 flex items-center gap-2 text-lg font-semibold"><CalendarCheck size={20} className="text-success" />You are booked</div>
        <Summary b={done.booking} tz={tz} />
        {done.videoMissing && <div className="mt-3"><Notice tone="warning">The video link could not be created yet. {page.displayName} will send it separately.</Notice></div>}
        <p className="mt-4 text-[13px] text-muted">A confirmation is on its way to {done.booking.inviteeEmail}. Need to change it? <a className="text-link hover:underline" href={done.manageUrl}>Reschedule or cancel</a>.</p>
      </Shell>
    )
  }

  return (
    <Shell>
      <div className="mb-5">
        <div className="text-[13px] text-muted">Book time with</div>
        <h1 className="text-xl font-semibold">{page.displayName}</h1>
        <div className="text-[12px] text-muted">Times shown in {tz}</div>
      </div>
      {error && <div className="mb-3"><Notice tone="danger">{error}</Notice></div>}
      {!type ? (
        page.types.length === 0 ? <Notice>No meeting types are open for booking right now.</Notice> : (
          <div className="space-y-2">
            {page.types.map((t) => (
              <button key={t.id} type="button" onClick={() => { setType(t); setDuration(t.durationMinutes) }} className="flex w-full items-start gap-3 rounded-lg border border-line p-4 text-left hover:bg-subtle">
                <span className="mt-1 h-3 w-3 shrink-0 rounded-full" style={{ background: t.color }} />
                <span className="min-w-0">
                  <span className="block font-medium">{t.title}</span>
                  <span className="block text-[13px] text-muted">{t.durationMinutes} min · {LOCATION_LABEL[t.location]}</span>
                  {t.description && <span className="mt-1 block text-[13px] text-muted">{t.description}</span>}
                </span>
              </button>
            ))}
          </div>
        )
      ) : (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            {(page.types.length > 1 || slot) && <Button variant="ghost" onClick={() => (slot ? setSlot(null) : setType(null))}><ArrowLeft size={14} />Back</Button>}
            <div className="font-medium">{type.title}</div>
            <div className="text-[13px] text-muted">· {LOCATION_LABEL[type.location]}</div>
          </div>
          {!slot && type.durationOptions.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {[type.durationMinutes, ...type.durationOptions].filter((n, i, a) => a.indexOf(n) === i).map((n) => (
                <Button key={n} variant={n === duration ? 'primary' : 'secondary'} onClick={() => setDuration(n)}>{n} min</Button>
              ))}
            </div>
          )}
          {!slot ? (
            <SlotPicker slug={slug} type={type} duration={duration} tz={tz} maxWindowDays={page.maxWindowDays} onPick={setSlot} />
          ) : (
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-[14px]"><Clock size={14} />{formatInZone(new Date(slot.start), tz)} · {duration} min</div>
              <Field label="Your name" required><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" /></Field>
              <Field label="Email" required><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="email" /></Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Phone"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} autoComplete="tel" /></Field>
                <Field label="Company"><Input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} autoComplete="organization" /></Field>
              </div>
              <Field label="Anything to prepare?"><Textarea rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
              <Button variant="primary" disabled={sending} onClick={() => void submit()}>{sending ? <Spinner /> : null}Confirm booking</Button>
            </div>
          )}
        </div>
      )}
    </Shell>
  )
}

/** The invitee's reschedule / cancel page, /booking/<token> (the secret link from the confirmation email). */
export function ManageBookingPage({ token }: { token: string }) {
  const tz = browserTimeZone()
  const [data, setData] = useState<ManageResponse | null>(null)
  const [error, setError] = useState('')
  const [mode, setMode] = useState<'view' | 'cancel' | 'reschedule'>('view')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    publicGet<ManageResponse>(`/api/booking/manage/${encodeURIComponent(token)}`).then(setData).catch((e) => setError(msg(e)))
  }, [token])
  useEffect(load, [load])

  const act = async (body: Record<string, unknown>) => {
    setBusy(true)
    setError('')
    try {
      const r = await publicPost<{ booking: PublicBookingView; manageUrl?: string }>(`/api/booking/manage/${encodeURIComponent(token)}`, body)
      if (r.manageUrl && r.manageUrl !== window.location.href) window.location.href = r.manageUrl
      else { setMode('view'); load() }
    } catch (e) {
      setError(msg(e))
    } finally {
      setBusy(false)
    }
  }

  if (error && !data) return <Shell><Notice tone="danger">{error}</Notice></Shell>
  if (!data) return <Shell><Skeleton className="h-40" /></Shell>
  const b = data.booking
  return (
    <Shell>
      <h1 className="mb-4 text-xl font-semibold">{b.status === 'cancelled' ? 'This booking is cancelled' : 'Your booking'}</h1>
      {error && <div className="mb-3"><Notice tone="danger">{error}</Notice></div>}
      <Summary b={b} tz={tz} />
      {b.status === 'cancelled' && b.cancelReason && <p className="mt-3 text-[13px] text-muted">Reason: {b.cancelReason}</p>}
      {b.status === 'cancelled' && data.slug && <p className="mt-3 text-[13px]"><a className="text-link hover:underline" href={`/book/${data.slug}`}>Book a new time</a></p>}
      {data.canChange && mode === 'view' && (
        <div className="mt-4 flex gap-2">
          {data.slug && data.type && <Button variant="primary" onClick={() => setMode('reschedule')}>Reschedule</Button>}
          <Button variant="danger" onClick={() => setMode('cancel')}>Cancel booking</Button>
        </div>
      )}
      {mode === 'cancel' && (
        <div className="mt-4 space-y-3">
          <Field label="Reason (optional)"><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <div className="flex gap-2"><Button onClick={() => setMode('view')}>Keep it</Button><Button variant="danger" disabled={busy} onClick={() => void act({ action: 'cancel', reason })}>Cancel booking</Button></div>
        </div>
      )}
      {mode === 'reschedule' && data.slug && data.type && (
        <div className="mt-4 space-y-3">
          <div className="text-[13px] text-muted">Pick a new time ({tz})</div>
          <SlotPicker slug={data.slug} type={{ id: '', slug: data.type.slug, title: data.type.title, description: '', durationMinutes: data.type.durationMinutes, durationOptions: [], location: b.location, color: '' }}
            duration={data.type.durationMinutes} tz={tz} maxWindowDays={60} onPick={(s) => void act({ action: 'reschedule', start: s.start })} />
          <Button variant="ghost" onClick={() => setMode('view')}>Back</Button>
        </div>
      )}
    </Shell>
  )
}
