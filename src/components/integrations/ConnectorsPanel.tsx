import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, ChevronRight } from 'lucide-react'
import { CATEGORY_LABELS, CATEGORY_ORDER, type ConnectorCategory, type ConnectorState } from '#/lib/integrations/types'
import type { IntegrationEvent } from '#/lib/integrations/types'
import { api, errorMessage } from '#/lib/api'
import { Loadable } from '#/lib/useApiData'
import { integrationsApi } from '#/services/integrations/client'
import { useServerData, type MeetingsOverview } from '#/scheduling/client'
import { usePerms } from '#/hooks/useData'
import { confirmDialog, toast } from '#/utils/toast'
import { cn } from '#/utils/id'
import { Button, buttonClass } from '#/components/ui/Button'
import { Drawer } from '#/components/ui/Modal'
import { Badge, EmptyState, Notice, Spinner } from '#/components/ui/misc'
import { Field, Input, SearchInput, Select, Switch } from '#/components/ui/controls'
import { Icon } from '#/components/ui/Icon'
import { SetupRequired } from '#/components/ui/SetupRequired'
import { AppLink } from '#/components/layout/AppLink'
import { WhatsAppConnectButton } from './WhatsAppConnectButton'
import { BrandLogo } from './BrandLogo'
import { COMING_SOON, CONNECTOR_BRAND, type ComingSoonApp } from './catalog'
import { isLive, STATUS_COLOR, STATUS_LABEL, useConnectors, type ConnectorView } from './useConnectors'

const fmt = (iso?: string) => (iso ? new Date(iso).toLocaleString() : '')

function CopyRow({ label, value }: { label: string; value: string }) {
  return (
    <Field label={label}>
      <div className="flex gap-1.5">
        <Input readOnly value={value} onFocus={(e) => e.currentTarget.select()} className="font-mono text-[12px]" />
        <Button size="sm" icon="Copy" onClick={() => void navigator.clipboard?.writeText(value).then(() => toast.success('Copied'))}>Copy</Button>
      </div>
    </Field>
  )
}

function ConnectAction({ v, onChange, compact }: { v: ConnectorView; onChange: () => void; compact?: boolean }) {
  const { def, state } = v
  const [busy, setBusy] = useState(false)
  if (!state || state.status === 'setup_required') return null
  const reconnect = state.status === 'error' || state.status === 'connected'
  if (def.auth === 'embedded_signup') {
    const pc = state.publicConfig ?? {}
    return <WhatsAppConnectButton appId={pc.appId ?? ''} configId={pc.configId ?? ''} graphVersion={pc.graphVersion ?? 'v24.0'} reconnect={reconnect} onConnected={onChange} />
  }
  // credentials are typed into the details drawer
  if (def.auth === 'credentials') return null
  const go = async () => {
    setBusy(true)
    try {
      const r = await integrationsApi.connect(def.id)
      if (r.url) {
        window.location.href = r.url
        return
      }
      toast.success(`${def.name} connected`)
      onChange()
    } catch (e) {
      toast.error(`${def.name} could not be connected`, errorMessage(e))
      onChange()
    } finally {
      setBusy(false)
    }
  }
  const label = def.auth === 'env' ? (reconnect ? 'Re-check' : 'Enable') : reconnect ? 'Reconnect' : `Connect ${def.name}`
  return <Button size={compact ? 'xs' : 'sm'} variant={reconnect ? 'neutral' : 'primary'} icon={def.auth === 'oauth' ? 'ExternalLink' : 'Plug'} disabled={busy} onClick={() => void go()}>{busy ? 'Working…' : label}</Button>
}

function CredentialsForm({ v, onChange }: { v: ConnectorView; onChange: () => void }) {
  const { def, state } = v
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries((def.configFields ?? []).map((f) => [f.id, f.secret ? '' : String(state?.config[f.id] ?? '')])))
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      await integrationsApi.connect(def.id, vals)
      toast.success(`${def.name} connected`)
      onChange()
    } catch (e) {
      toast.error(`${def.name} could not be connected`, errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-3">
      {(def.configFields ?? []).map((f) => (
        <Field key={f.id} label={f.label} hint={f.secret && state?.config[f.id] === true ? 'Saved (encrypted). Leave empty to keep it.' : f.hint} required={f.required && !(f.secret && state?.config[f.id] === true)}>
          {f.type === 'select' ? (
            <Select value={vals[f.id] ?? ''} onChange={(e) => setVals({ ...vals, [f.id]: e.target.value })} items={(f.options ?? []).map((o) => ({ value: o.value, label: o.label }))} />
          ) : (
            <Input type={f.type === 'password' ? 'password' : f.type === 'email' ? 'email' : 'text'} autoComplete="off" placeholder={f.placeholder} value={vals[f.id] ?? ''} onChange={(e) => setVals({ ...vals, [f.id]: e.target.value })} />
          )}
        </Field>
      ))}
      <p className="text-xs text-muted">Credentials are checked with {def.name}, then stored encrypted on the server. They are never shown again or sent to this browser.</p>
      <Button variant="primary" icon="Plug" disabled={busy} onClick={() => void save()}>{busy ? 'Checking…' : isLive(state) ? 'Save and reconnect' : 'Connect'}</Button>
    </div>
  )
}

function SyncPrefs({ v, onChange }: { v: ConnectorView; onChange: () => void }) {
  const { def, state } = v
  const [prefs, setPrefs] = useState(state?.syncPrefs ?? {})
  useEffect(() => setPrefs(state?.syncPrefs ?? {}), [state?.syncPrefs])
  if (!def.syncOptions?.length) return null
  const save = async (next: Record<string, boolean | string>) => {
    setPrefs(next)
    try {
      await integrationsApi.savePrefs(def.id, next)
      onChange()
    } catch (e) {
      toast.error('Preferences were not saved', errorMessage(e))
    }
  }
  return (
    <DrawerSection title="Settings">
      {def.syncOptions.map((o) =>
        o.type === 'boolean' ? (
          <div key={o.id}>
            <Switch checked={!!prefs[o.id]} onChange={(val) => void save({ ...prefs, [o.id]: val })} label={o.label} />
            {o.description && <p className="ml-11 text-xs text-muted">{o.description}</p>}
          </div>
        ) : (
          <Field key={o.id} label={o.label} hint={o.description}>
            <Select value={String(prefs[o.id] ?? o.default)} onChange={(e) => void save({ ...prefs, [o.id]: e.target.value })} items={(o.options ?? []).map((x) => ({ value: x.value, label: x.label }))} />
          </Field>
        ),
      )}
    </DrawerSection>
  )
}

function EventLog({ id, nonce }: { id: string; nonce: number }) {
  const [events, setEvents] = useState<IntegrationEvent[] | null>(null)
  useEffect(() => {
    let live = true
    integrationsApi.events(id).then((r) => live && setEvents(r.events), () => live && setEvents([]))
    return () => { live = false }
  }, [id, nonce])
  return (
    <DrawerSection title="Activity and errors">
      {events === null ? <Spinner size={14} /> : events.length === 0 ? <p className="text-[13px] text-muted">Nothing yet.</p> : (
        <ul className="space-y-1.5">
          {events.map((e) => (
            <li key={e.id} className="flex items-start gap-2 text-[13px]">
              <Icon name={e.level === 'error' ? 'AlertTriangle' : e.level === 'warning' ? 'Info' : 'CircleCheck'} size={14} className={e.level === 'error' ? 'mt-0.5 shrink-0 text-danger' : 'mt-0.5 shrink-0 text-muted'} />
              <div className="min-w-0"><div>{e.message}</div><div className="text-xs text-muted-2">{fmt(e.created_at)}</div></div>
            </li>
          ))}
        </ul>
      )}
    </DrawerSection>
  )
}

function DrawerSection({ title, children, hint }: { title: string; children: React.ReactNode; hint?: string }) {
  return (
    <section className="space-y-3 border-t border-line pt-5 first:border-t-0 first:pt-0">
      <div>
        <h3 className="section-label">{title}</h3>
        {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
      </div>
      {children}
    </section>
  )
}

/** The signed-in user's own Zoom / Google account, used by the Meetings and Bookings pages (/api/meetings). */
function PersonalMeetingAccount({ provider }: { provider: 'zoom' | 'google' }) {
  const { data, loading, missing, reload } = useServerData<MeetingsOverview>('/api/meetings')
  const [busy, setBusy] = useState(false)
  const name = provider === 'zoom' ? 'Zoom' : 'Google'
  const s = data?.status[provider]
  const connect = async () => {
    setBusy(true)
    try {
      const { url } = await api<{ url: string }>('/api/meetings', { body: { action: 'connect', provider, returnTo: '/integrations' } })
      window.location.href = url
    } catch (e) {
      toast.error(`Could not connect ${name}`, errorMessage(e))
      setBusy(false)
    }
  }
  const disconnect = async () => {
    setBusy(true)
    try {
      await api('/api/meetings', { body: { action: 'disconnect', provider } })
      toast.success(`${name} account disconnected`, 'Existing meetings were kept.')
      await reload()
    } catch (e) {
      toast.error('Not disconnected', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <DrawerSection title={`Your ${name} account`} hint={`Meetings and booking links you create are made in your own ${name} account.`}>
      {loading && !data ? <Spinner size={14} /> : missing?.length || (s && !s.configured) ? (
        <SetupRequired missing={missing?.length ? missing : s?.missing ?? []}>The server needs {name} app credentials before personal accounts can connect.</SetupRequired>
      ) : s?.connected ? (
        <div className="flex flex-wrap items-center gap-2">
          <Badge color={STATUS_COLOR.connected}>Connected</Badge>
          {s.accountEmail && <span className="text-[13px] text-muted">{s.accountEmail}</span>}
          <Button variant="ghost" icon="Unlink" className="ml-auto" disabled={busy} onClick={() => void disconnect()}>Disconnect</Button>
        </div>
      ) : (
        <Button variant="primary" icon="ExternalLink" disabled={busy || !data} onClick={() => void connect()}>{busy ? 'Opening…' : `Connect your ${name} account`}</Button>
      )}
    </DrawerSection>
  )
}

const PERSONAL: Record<string, 'zoom' | 'google'> = { zoom: 'zoom', google_meet: 'google', google_calendar: 'google' }

function ConnectorDrawer({ v, onClose, onChange }: { v: ConnectorView; onClose: () => void; onChange: () => void }) {
  const { def, state } = v
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState<'test' | 'disconnect' | null>(null)
  const can = usePerms().can('accessSettings')
  const refresh = () => {
    setNonce((n) => n + 1)
    onChange()
  }
  const test = async () => {
    setBusy('test')
    try {
      const r = await integrationsApi.test(def.id)
      toast.success(`${def.name} works`, r.detail)
    } catch (e) {
      toast.error(`${def.name} test failed`, errorMessage(e))
    } finally {
      setBusy(null)
      refresh()
    }
  }
  const disconnect = async () => {
    const ok = await confirmDialog({ title: `Disconnect ${def.name}?`, message: `${def.disconnectNote ?? 'Existing CRM data is kept.'} You can reconnect at any time.`, confirmLabel: 'Disconnect', danger: true })
    if (!ok) return
    setBusy('disconnect')
    try {
      await integrationsApi.disconnect(def.id)
      toast.success(`${def.name} disconnected`, 'Your CRM data was kept.')
    } catch (e) {
      toast.error('Could not disconnect', errorMessage(e))
    } finally {
      setBusy(null)
      refresh()
    }
  }
  const pc = state?.publicConfig ?? {}
  const personal = PERSONAL[def.id]
  return (
    <Drawer open onClose={onClose} title={def.name} subtitle={CATEGORY_LABELS[def.category]} width="max-w-xl">
      <div className="space-y-5 p-5">
        <div className="flex items-start gap-3.5">
          <BrandLogo brand={CONNECTOR_BRAND[def.id]?.brand} fallbackIcon={def.icon} size={48} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2"><StatusPill state={state} />{state?.accountLabel && <span className="truncate text-[13px] text-muted">{state.accountLabel}</span>}</div>
            <p className="mt-1.5 text-[13px] text-muted">{def.description}</p>
            {state?.connectedAt && isLive(state) && <p className="mt-1 text-xs text-muted-2">Connected {fmt(state.connectedAt)}{state.lastSyncAt ? ` · last sync ${fmt(state.lastSyncAt)}` : ''}</p>}
          </div>
        </div>

        {state?.status === 'setup_required' && <SetupRequired missing={state.missing}>{def.name} needs server configuration before anyone can connect it.</SetupRequired>}
        {state?.status === 'error' && <Notice tone="danger"><strong>{def.name} needs attention.</strong> {state.lastError} {state.lastErrorAt && <span className="text-muted">({fmt(state.lastErrorAt)})</span>}</Notice>}
        {!can && <Notice>Only workspace admins can connect or change integrations.</Notice>}

        {can && state && state.status !== 'setup_required' && (
          <DrawerSection title={personal ? 'Workspace connection' : 'Connection'} hint={def.auth === 'credentials' ? `Enter your ${def.name} account details.` : def.auth === 'oauth' ? `You will be sent to ${def.name} to approve access, then brought back here.` : undefined}>
            {def.auth === 'credentials' ? <CredentialsForm v={v} onChange={refresh} /> : <div className="flex flex-wrap gap-2"><ConnectAction v={v} onChange={refresh} /></div>}
            {def.auth === 'env' && <p className="text-xs text-muted">This provider uses the account configured on the server ({def.requiredEnv.join(', ')}). Enabling checks the key with {def.name}.</p>}
            {isLive(state) && (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" icon="RefreshCw" disabled={!!busy} onClick={() => void test()}>{busy === 'test' ? 'Testing…' : 'Test connection'}</Button>
                <Button variant="ghost" icon="Unlink" disabled={!!busy} onClick={() => void disconnect()}>Disconnect</Button>
              </div>
            )}
          </DrawerSection>
        )}

        {personal && <PersonalMeetingAccount provider={personal} />}

        {state && state.status !== 'setup_required' && <SyncPrefs v={v} onChange={refresh} />}

        {(pc.redirectUri || pc.inboundUrl || pc.webhookUrl) && (
          <DrawerSection title={`Addresses for ${def.name}`}>
            {pc.redirectUri && <CopyRow label="OAuth redirect URL (add it to the OAuth app)" value={pc.redirectUri} />}
            {pc.inboundUrl && <CopyRow label="Inbound email webhook URL (private)" value={pc.inboundUrl} />}
            {pc.webhookUrl && <CopyRow label={def.id === 'whatsapp' ? 'Webhook callback URL (Meta app > WhatsApp > Configuration)' : 'Webhook URL (private)'} value={pc.webhookUrl} />}
          </DrawerSection>
        )}

        <DrawerSection title="Permissions">
          <ul className="space-y-1 text-[13px]">{def.permissions.map((p) => <li key={p} className="flex gap-2"><Icon name="ShieldCheck" size={14} className="mt-0.5 shrink-0 text-muted" />{p}</li>)}</ul>
          {def.id === 'whatsapp' && <p className="text-xs text-muted">Conversation charges are billed by Meta to your own WhatsApp Business account. Zedue never handles that billing.</p>}
        </DrawerSection>

        {state && state.status !== 'setup_required' && <EventLog id={def.id} nonce={nonce} />}

        <div className="flex flex-wrap gap-3 border-t border-line pt-5 text-[13px]">
          {def.appPath && (isLive(state) || personal) && <AppLink to={def.appPath} className="font-medium text-link hover:underline">Open in Zedue</AppLink>}
          {def.docsUrl && <a href={def.docsUrl} target="_blank" rel="noreferrer" className="font-medium text-link hover:underline">{def.name} documentation</a>}
        </div>
      </div>
    </Drawer>
  )
}

function ComingSoonDrawer({ app, onClose }: { app: ComingSoonApp; onClose: () => void }) {
  return (
    <Drawer open onClose={onClose} title={app.name} subtitle={CATEGORY_LABELS[app.category]} width="max-w-xl">
      <div className="space-y-5 p-5">
        <div className="flex items-start gap-3.5">
          <BrandLogo brand={app.brand} size={48} />
          <div className="min-w-0 flex-1">
            <Badge color="#fc7c1e">Coming soon</Badge>
            <p className="mt-1.5 text-[13px] text-muted">{app.description}</p>
          </div>
        </div>
        <Notice>{app.name} is not available to connect yet. Nothing is shared with {app.name} until it is released and you connect it.</Notice>
        {app.alternative && (
          <DrawerSection title="Available today">
            <AppLink to={app.alternative.to} onClick={onClose} className={buttonClass('neutral', 'sm', 'w-fit')}>{app.alternative.label}<ArrowRight size={14} /></AppLink>
          </DrawerSection>
        )}
      </div>
    </Drawer>
  )
}

function StatusPill({ state, soon }: { state?: ConnectorState; soon?: boolean }) {
  if (soon) return <Badge color="#fc7c1e">Coming soon</Badge>
  if (!state) return <Badge>…</Badge>
  const color = STATUS_COLOR[state.status]
  return (
    <Badge color={color}>
      <span className="size-1.5 rounded-full" style={{ background: color ?? 'var(--muted-2)' }} />
      {STATUS_LABEL[state.status]}
    </Badge>
  )
}

function AppCard({ name, brand, fallbackIcon, category, description, state, soon, footer, onOpen }: { name: string; brand?: string; fallbackIcon?: string; category: ConnectorCategory; description: string; state?: ConnectorState; soon?: boolean; footer?: React.ReactNode; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn('group flex h-full flex-col rounded-xl border border-line bg-surface p-4 text-left transition hover:border-line-strong hover:bg-subtle', soon && 'opacity-80 hover:opacity-100')}
    >
      <div className="flex w-full items-start justify-between gap-2">
        <BrandLogo brand={brand} fallbackIcon={fallbackIcon} size={40} className={cn(soon && 'grayscale-[35%]')} />
        <StatusPill state={state} soon={soon} />
      </div>
      <h3 className="mt-3 text-[14px] font-semibold text-fg">{name}</h3>
      <p className="text-xs text-muted-2">{CATEGORY_LABELS[category]}</p>
      <p className="mt-1.5 line-clamp-2 text-[13px] text-muted">{description}</p>
      <div className="mt-auto flex w-full items-center justify-between gap-2 pt-3 text-xs">
        <span className="min-w-0 truncate text-muted">{footer}</span>
        <span className="inline-flex shrink-0 items-center gap-1 font-medium text-muted transition group-hover:text-fg">
          {soon ? 'Details' : isLive(state) ? 'Manage' : 'Set up'}
          <ChevronRight size={13} />
        </span>
      </div>
    </button>
  )
}

const cardFooter = (state?: ConnectorState) =>
  state?.status === 'setup_required' ? `Missing ${state.missing.join(', ')}` : state?.status === 'error' ? state.lastError : isLive(state) ? state?.accountLabel : undefined

type Filter = 'all' | 'connected' | 'soon' | ConnectorCategory

const readParam = (k: string) => (typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get(k))
function writeAppParam(id: string | null) {
  const sp = new URLSearchParams(window.location.search)
  if (id) sp.set('app', id)
  else sp.delete('app')
  const q = sp.toString()
  window.history.replaceState(null, '', window.location.pathname + (q ? `?${q}` : ''))
}

/**
 * Every integration as a searchable grid of app cards; a card opens its setup drawer. With `categories` it renders only those
 * connectors, without the toolbar (used inside the Email and WhatsApp tabs).
 */
export function ConnectorsPanel({ categories }: { categories?: string[] }) {
  const q = useConnectors()
  const embedded = !!categories
  const [open, setOpenState] = useState<string | null>(() => (embedded ? null : readParam('app') ?? readParam('connected')))
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const setOpen = (id: string | null) => {
    setOpenState(id)
    if (!embedded) writeAppParam(id)
  }

  const views = q.views.filter((v) => !categories || categories.includes(v.def.category))
  const current = open ? q.byId(open) : undefined
  const soonOpen = open && !current ? COMING_SOON.find((a) => a.id === open) : undefined

  const needle = query.trim().toLowerCase()
  const matches = (...parts: (string | undefined)[]) => !needle || parts.join(' ').toLowerCase().includes(needle)
  const shownViews = views.filter((v) => {
    if (filter === 'soon') return false
    if (filter === 'connected' && !isLive(v.state)) return false
    if (filter !== 'all' && filter !== 'connected' && v.def.category !== filter) return false
    return matches(v.def.name, v.def.description, CATEGORY_LABELS[v.def.category], CONNECTOR_BRAND[v.def.id]?.keywords)
  })
  const shownSoon = embedded ? [] : COMING_SOON.filter((a) => (filter === 'all' || filter === 'soon' || filter === a.category) && matches(a.name, a.description, CATEGORY_LABELS[a.category], a.keywords))

  const chips = useMemo(() => {
    const cats = CATEGORY_ORDER.filter((c) => q.views.some((v) => v.def.category === c) || COMING_SOON.some((a) => a.category === c))
    return [
      { id: 'all' as Filter, label: 'All', count: q.views.length + COMING_SOON.length },
      { id: 'connected' as Filter, label: 'Connected', count: q.views.filter((v) => isLive(v.state)).length },
      ...cats.map((c) => ({ id: c as Filter, label: CATEGORY_LABELS[c], count: q.views.filter((v) => v.def.category === c).length + COMING_SOON.filter((a) => a.category === c).length })),
      { id: 'soon' as Filter, label: 'Coming soon', count: COMING_SOON.length },
    ]
  }, [q.views])

  const sorted = [...shownViews].sort((a, b) => Number(isLive(b.state)) - Number(isLive(a.state)) || CATEGORY_ORDER.indexOf(a.def.category) - CATEGORY_ORDER.indexOf(b.def.category) || (a.def.order ?? 99) - (b.def.order ?? 99))

  return (
    <Loadable q={q} label="Integrations need sign-in, which is not connected yet.">
      {() => (
        <div className="space-y-5">
          {!embedded && (
            <div className="flex flex-col gap-3">
              <SearchInput value={query} onChange={setQuery} placeholder="Search apps, e.g. Zoom, payments, email…" className="w-full sm:max-w-sm" />
              <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter apps">
                {chips.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="tab"
                    aria-selected={filter === c.id}
                    onClick={() => setFilter(c.id)}
                    className={cn('inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition', filter === c.id ? 'border-fg bg-fg text-app' : 'border-line text-muted hover:border-line-strong hover:text-fg')}
                  >
                    {c.label}
                    <span className={cn('tabular-nums', filter === c.id ? 'opacity-70' : 'text-muted-2')}>{c.count}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {sorted.length + shownSoon.length === 0 ? (
            <EmptyState icon="Search" title="No apps match" description={needle ? `Nothing found for “${query.trim()}”.` : 'Nothing is connected yet.'} action={<Button onClick={() => { setQuery(''); setFilter('all') }}>Show all apps</Button>} />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {sorted.map((v) => (
                <AppCard key={v.def.id} name={v.def.name} brand={CONNECTOR_BRAND[v.def.id]?.brand} fallbackIcon={v.def.icon} category={v.def.category} description={v.def.description} state={v.state} footer={cardFooter(v.state)} onOpen={() => setOpen(v.def.id)} />
              ))}
              {shownSoon.map((a) => (
                <AppCard key={a.id} name={a.name} brand={a.brand} category={a.category} description={a.description} soon onOpen={() => setOpen(a.id)} />
              ))}
            </div>
          )}

          {current && <ConnectorDrawer v={current} onClose={() => setOpen(null)} onChange={q.reload} />}
          {soonOpen && <ComingSoonDrawer app={soonOpen} onClose={() => setOpen(null)} />}
        </div>
      )}
    </Loadable>
  )
}

export type { ConnectorState }
