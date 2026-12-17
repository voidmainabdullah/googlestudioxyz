import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Globe, ImageUp, Loader2, RotateCcw } from 'lucide-react'
import { Popover } from '#/components/ui/Popover'
import { Button } from '#/components/ui/Button'
import { Input } from '#/components/ui/controls'
import { usePrefsStore } from '#/lib/prefs/userPrefs'
import { loadFavicon, setFaviconOverride, validOverride, type FaviconResult } from '#/lib/favicon/client'
import { siteDomain } from '#/lib/favicon/url'
import { cn } from '#/utils/id'

/** Fetch state for one website, re-run when the URL or the user's overrides change. */
export function useFavicon(website: string | undefined | null): FaviconResult | { status: 'loading' } | { status: 'empty' } {
  const domain = siteDomain(website ?? '')
  const overrides = usePrefsStore((s) => s.entries['account::favicon-overrides']?.value)
  const [state, setState] = useState<FaviconResult | { status: 'loading' } | { status: 'empty' }>(domain ? { status: 'loading' } : { status: 'empty' })
  useEffect(() => {
    if (!domain || !website) return setState({ status: 'empty' })
    let live = true
    setState({ status: 'loading' })
    const t = setTimeout(() => void loadFavicon(website).then((r) => live && setState(r)), 250)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [domain, overrides]) // eslint-disable-line react-hooks/exhaustive-deps
  return state
}

/** A website's icon, with the default globe whenever there is none (or it is still loading, or the proxy needs setup). */
export function Favicon({ url, size = 16, className }: { url: string | undefined | null; size?: number; className?: string }) {
  const state = useFavicon(url)
  const [broken, setBroken] = useState(false)
  useEffect(() => setBroken(false), [url])
  const title = state.status === 'setup_required' ? `Favicons: setup required${state.missing.length ? ` (${state.missing.join(', ')})` : ''}` : undefined
  if (state.status === 'ok' && !broken) {
    return <img src={state.src} alt="" width={size} height={size} onError={() => setBroken(true)} className={cn('shrink-0 rounded-[3px] object-contain', className)} style={{ width: size, height: size }} draggable={false} />
  }
  return (
    <span title={title} className={cn('inline-flex shrink-0 items-center justify-center text-muted', className)} style={{ width: size, height: size }}>
      {state.status === 'loading' ? <Loader2 size={Math.max(10, size - 4)} aria-hidden className="animate-spin opacity-60" /> : <Globe size={size} aria-hidden strokeWidth={1.75} />}
    </span>
  )
}

/** "Use a different icon": paste an image address or upload a small image; "Automatic" goes back to the fetched one. */
function OverrideMenu({ url, close }: { url: string; close: () => void }) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string>()
  const file = useRef<HTMLInputElement>(null)
  const state = useFavicon(url)
  const apply = (src: string) => {
    const bad = validOverride(src)
    if (bad) return setError(bad)
    setFaviconOverride(url, src)
    close()
  }
  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    if (!f.type.startsWith('image/')) return setError('Choose an image file.')
    if (f.size > 64 * 1024) return setError('That image is too large (keep it under 64 KB).')
    const reader = new FileReader()
    reader.onload = () => apply(String(reader.result))
    reader.readAsDataURL(f)
  }
  return (
    <div className="space-y-2.5 p-1 text-[13px]">
      <div className="flex items-center gap-2">
        <Favicon url={url} size={20} />
        <span className="min-w-0 flex-1 truncate font-medium">{siteDomain(url)}</span>
      </div>
      <label className="block space-y-1">
        <span className="text-xs text-muted">Icon image address</span>
        <Input value={text} placeholder="https://…/logo.png" onChange={(e) => { setText(e.target.value); setError(undefined) }} onKeyDown={(e) => e.key === 'Enter' && text.trim() && apply(text)} />
      </label>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      <div className="flex flex-wrap gap-1.5">
        <Button size="xs" variant="primary" disabled={!text.trim()} onClick={() => apply(text)}>Use this icon</Button>
        <Button size="xs" onClick={() => file.current?.click()}><ImageUp size={12} /> Upload</Button>
        {state.status === 'ok' && state.overridden && (
          <Button size="xs" variant="ghost" onClick={() => { setFaviconOverride(url, null); close() }}><RotateCcw size={12} /> Automatic</Button>
        )}
      </div>
      <input ref={file} type="file" accept="image/png,image/x-icon,image/gif,image/jpeg,image/webp,image/svg+xml" hidden onChange={onFile} />
    </div>
  )
}

/**
 * The website URL field: as you type a URL the site's favicon is fetched through the server proxy and shown in the field;
 * no icon (or no setup yet) shows the default globe; the icon button opens a manual override.
 */
export function FaviconFetcher({ value, onChange, placeholder = 'https://', disabled, className, invalid, id, 'aria-label': ariaLabel }: { value: string; onChange: (v: string) => void; placeholder?: string; disabled?: boolean; className?: string; invalid?: boolean; id?: string; 'aria-label'?: string }) {
  const valid = !!siteDomain(value)
  return (
    <div className={cn('relative', className)}>
      <Popover
        width={280}
        label="Website icon"
        trigger={({ toggle, ref }) => (
          <button
            ref={ref}
            type="button"
            onClick={toggle}
            disabled={disabled || !valid}
            aria-label={valid ? 'Change website icon' : 'Website icon'}
            title={valid ? 'Change icon' : undefined}
            className="absolute inset-y-0 left-0 z-[1] flex w-9 items-center justify-center rounded-l-lg text-muted hover:text-fg disabled:cursor-default"
          >
            <Favicon url={valid ? value : null} size={16} />
          </button>
        )}
      >
        {(close) => <OverrideMenu url={value} close={close} />}
      </Popover>
      <Input id={id} aria-label={ariaLabel} type="url" inputMode="url" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} disabled={disabled} className={cn('pl-9!', invalid && 'border-danger')} />
    </div>
  )
}
