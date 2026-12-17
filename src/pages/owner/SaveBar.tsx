import { Button } from '#/components/ui/Button'
import { Spinner } from '#/components/ui/misc'
import type { SectionId } from './draft'
import { useOwner } from './OwnerDraft'

const NAMES: Record<SectionId, string> = { plans: 'Plans', matrix: 'Feature matrix', limits: 'Limits', costs: 'AI costs', free: 'Free credits', pricing: 'Pricing page' }

/** Save / Discard (and Publish for pricing) for one section. The same changes are also covered by the global bar. */
export function SectionActions({ section, publish }: { section: SectionId; publish?: boolean }) {
  const o = useOwner()
  const n = o.counts[section]
  const busy = o.busy !== null
  return (
    <>
      {n > 0 && <span className="text-xs text-muted" aria-live="polite">{n} unsaved</span>}
      <Button disabled={n === 0 || busy} onClick={() => o.discard(section)}>Discard</Button>
      <Button variant={publish ? 'secondary' : 'primary'} disabled={n === 0 || busy} onClick={() => void o.saveSection(section)}>{o.busy === section ? 'Saving…' : publish ? 'Save draft' : 'Save'}</Button>
      {publish && <Button variant="primary" icon="Rocket" disabled={busy || (n === 0 && !o.unpublished)} onClick={() => void o.publish()}>{o.busy === 'publish' ? 'Publishing…' : 'Publish'}</Button>}
    </>
  )
}

/** Sticky bar for the whole console: save or publish everything editable at once. */
export function GlobalSaveBar() {
  const o = useOwner()
  const busy = o.busy !== null
  const parts = (Object.keys(NAMES) as SectionId[]).filter((s) => o.counts[s] > 0).map((s) => `${NAMES[s]} ${o.counts[s]}`)
  const invalid = o.changes.filter((c) => c.problems.length).length
  const status = o.total > 0
    ? `${o.total} unsaved change${o.total === 1 ? '' : 's'}`
    : o.unpublished
      ? 'All changes saved. The pricing page has edits that are not published yet.'
      : 'All changes saved.'
  const quiet = o.total === 0 && !o.unpublished
  return (
    <div className="sticky bottom-3 z-30 mt-6" role="region" aria-label="Save and publish">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-line bg-surface/95 px-4 py-2.5 shadow-pop backdrop-blur">
        <div className="flex min-w-0 flex-1 items-center gap-2.5 text-[13px]" aria-live="polite">
          {busy ? <Spinner size={14} /> : <span className={`size-2 shrink-0 rounded-full ${o.total > 0 ? 'bg-amber-500' : o.unpublished ? 'bg-sky-500' : 'bg-success'}`} aria-hidden />}
          <div className="min-w-0">
            <div className="truncate font-medium">{busy ? (o.busy === 'publish' ? 'Publishing…' : 'Saving…') : status}</div>
            {parts.length > 0 && !busy && <div className="truncate text-xs text-muted">{parts.join(' · ')}{invalid > 0 ? ` · ${invalid} need${invalid === 1 ? 's' : ''} fixing` : ''}</div>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={o.total === 0 || busy} onClick={() => o.discard('all')}>Discard</Button>
          <Button variant="secondary" icon="Save" disabled={o.total === 0 || busy} onClick={() => void o.saveAll()}>Save all</Button>
          <Button variant="primary" icon="Rocket" disabled={busy || quiet} onClick={() => void o.publish()} title="Saves everything, then publishes the pricing page">Save &amp; publish</Button>
        </div>
      </div>
    </div>
  )
}
