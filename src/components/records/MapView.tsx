import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Locate, MapPin, Minus, Plus } from 'lucide-react'
import type { CrmRecord } from '#/types'
import { recordTitle } from '#/utils/records'
import { boundsOf, clusterPoints, fitView, geoFilter, geoPoints, guessLngField, locationFields, pickGeoField, project, TILE, unproject, type Cluster, type LatLng } from '#/services/geo'
import { EmptyState } from '#/components/ui/misc'
import { Button } from '#/components/ui/Button'
import { cn } from '#/utils/id'
import { createField } from '#/utils/fieldTypes'
import { useModuleStore } from '#/stores/moduleStore'
import { NeedField, Pager, RowDelete, usePaged } from './ViewShared'
import type { ViewProps } from './viewTypes'

const MAX_ZOOM = 17

/**
 * Map: records with a location field on a lightweight slippy map. Tiles are plain OpenStreetMap images (no key, no SDK);
 * markers are clustered by pixel distance and the list beside the map follows what is on screen. Offline, the markers still
 * plot on the plain background.
 */
export function MapView(props: ViewProps) {
  const { module, records, config, ctx, onOpen, onDelete } = props
  const geo = pickGeoField(module, config.geoFieldId)
  const lngField = geo?.type === 'number' ? (module.fields.find((f) => f.id === config.lngFieldId) ?? guessLngField(module, geo)) : undefined
  const { points, unlocated } = useMemo(() => geoPoints(module, records, geo, lngField), [module, records, geo, lngField])
  const byId = useMemo(() => new Map(records.map((r) => [r.id, r])), [records])

  const wrap = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 640, h: 440 })
  const [cam, setCam] = useState<{ center: LatLng; zoom: number }>({ center: { lat: 20, lng: 0 }, zoom: 2 })
  const [selected, setSelected] = useState<string | null>(null)
  const drag = useRef<{ x: number; y: number; cx: number; cy: number; moved: boolean } | null>(null)
  const fittedFor = useRef('')

  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const measure = () => setSize({ w: Math.max(240, el.clientWidth), h: Math.max(260, el.clientHeight) })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [points.length > 0])

  const fitAll = useCallback(() => setCam(fitView(points, size.w, size.h, 56, 14)), [points, size.w, size.h])
  // frame the data the first time it is available (and when another location field is chosen)
  useEffect(() => {
    const key = `${geo?.id}:${points.length > 0}`
    if (points.length && fittedFor.current !== key) { fittedFor.current = key; fitAll() }
  }, [points, geo?.id, fitAll])

  const zoomBy = useCallback((d: number, at?: { x: number; y: number }) => {
    setCam((c) => {
      const zoom = Math.min(MAX_ZOOM, Math.max(1, c.zoom + d))
      if (zoom === c.zoom) return c
      if (!at) return { ...c, zoom }
      // keep the point under the cursor fixed while zooming
      const cp = project(c.center, c.zoom)
      const world = { x: cp.x + (at.x - size.w / 2), y: cp.y + (at.y - size.h / 2) }
      const f = 2 ** (zoom - c.zoom)
      return { zoom, center: unproject(world.x * f - (at.x - size.w / 2), world.y * f - (at.y - size.h / 2), zoom) }
    })
  }, [size.w, size.h])

  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      zoomBy(e.deltaY < 0 ? 1 : -1, { x: e.clientX - r.left, y: e.clientY - r.top })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoomBy, points.length > 0])

  const clusters = useMemo(() => clusterPoints(points, cam.zoom), [points, cam.zoom])
  const bounds = useMemo(() => boundsOf(cam.center, cam.zoom, size.w, size.h), [cam, size])
  const visible = useMemo(() => geoFilter(points, bounds).map((p) => byId.get(p.id)).filter((r): r is CrmRecord => !!r), [points, bounds, byId])
  const [page, setPage] = usePaged(visible, 12, geo?.id)

  if (!locationFields(module).length) {
    return <NeedField props={props} icon="MapPin" title="Map needs a location field" description="Add an Address field (a city is enough) or a 'lat, lng' text field, then fill it in on your records." type="address" label="Address" configKey="geoFieldId" />
  }
  if (!points.length) {
    const needsLng = geo?.type === 'number' && !lngField
    return (
      <EmptyState
        icon="MapPin"
        title={records.length ? 'No records with a location yet' : 'No records to map'}
        description={needsLng
          ? `"${geo?.label}" is a latitude field. Add a longitude number field (named Longitude) so records can be placed.`
          : records.length
            ? `Fill in “${geo?.label}” on your records with a street address, a city (Leeds, Paris, Dubai…) or coordinates like 51.5074, -0.1278. ${unlocated.length} record${unlocated.length === 1 ? ' has' : 's have'} no usable location.`
            : 'Add records with a location to see them on the map.'}
        action={needsLng ? <Button variant="primary" icon="Plus" onClick={() => { const f = createField('number', module.fields.length, 'Longitude'); useModuleStore.getState().addField(module.id, f); props.onConfig({ lngFieldId: f.id }) }}>Add a longitude field</Button> : undefined}
      />
    )
  }

  const c0 = project(cam.center, cam.zoom)
  const origin = { x: c0.x - size.w / 2, y: c0.y - size.h / 2 }
  const toScreen = (p: LatLng) => { const w = project(p, cam.zoom); return { x: w.x - origin.x, y: w.y - origin.y } }
  const n = 2 ** cam.zoom
  const tx0 = Math.floor(origin.x / TILE)
  const tx1 = Math.floor((origin.x + size.w) / TILE)
  const ty0 = Math.max(0, Math.floor(origin.y / TILE))
  const ty1 = Math.min(n - 1, Math.floor((origin.y + size.h) / TILE))
  const tiles: { key: string; x: number; y: number; src: string }[] = []
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    const wx = ((tx % n) + n) % n
    tiles.push({ key: `${cam.zoom}/${tx}/${ty}`, x: tx * TILE - origin.x, y: ty * TILE - origin.y, src: `https://tile.openstreetmap.org/${cam.zoom}/${wx}/${ty}.png` })
  }
  const sel = selected ? byId.get(selected) : undefined
  const selPoint = selected ? points.find((p) => p.id === selected) : undefined

  const onCluster = (c: Cluster) => {
    if (c.ids.length === 1) { setSelected(c.ids[0] === selected ? null : c.ids[0]); return }
    const pts = points.filter((p) => c.ids.includes(p.id))
    const f = fitView(pts, size.w, size.h, 80, MAX_ZOOM)
    setCam({ center: f.center, zoom: Math.max(f.zoom, Math.min(MAX_ZOOM, cam.zoom + 1)) })
  }

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="overflow-hidden rounded-xl border border-line bg-surface">
        <div
          ref={wrap}
          className="relative h-[min(64vh,560px)] min-h-[320px] cursor-grab touch-none overflow-hidden bg-subtle select-none active:cursor-grabbing"
          role="application"
          aria-label={`Map of ${module.name}`}
          onPointerDown={(e) => { if (e.button === 0) drag.current = { x: e.clientX, y: e.clientY, cx: c0.x, cy: c0.y, moved: false } }}
          onPointerMove={(e) => {
            const d = drag.current
            if (!d) return
            const dx = e.clientX - d.x
            const dy = e.clientY - d.y
            if (!d.moved && Math.hypot(dx, dy) < 4) return
            d.moved = true
            setCam((c) => ({ ...c, center: unproject(d.cx - dx, d.cy - dy, c.zoom) }))
          }}
          onPointerUp={() => { setTimeout(() => { drag.current = null }, 0) }}
          onPointerLeave={() => { if (drag.current) setTimeout(() => { drag.current = null }, 0) }}
          onDoubleClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); zoomBy(1, { x: e.clientX - r.left, y: e.clientY - r.top }) }}
        >
          <div className="map-tiles pointer-events-none absolute inset-0" aria-hidden>
            {tiles.map((t) => (
              <img key={t.key} src={t.src} alt="" width={TILE} height={TILE} draggable={false} loading="lazy" onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} className="absolute max-w-none" style={{ left: t.x, top: t.y }} />
            ))}
          </div>
          {clusters.map((c) => {
            const p = toScreen(c)
            if (p.x < -40 || p.y < -40 || p.x > size.w + 40 || p.y > size.h + 40) return null
            const many = c.ids.length > 1
            const on = !many && c.ids[0] === selected
            return (
              <button
                key={c.key}
                type="button"
                onClick={(e) => { e.stopPropagation(); if (!drag.current?.moved) onCluster(c) }}
                onDoubleClick={(e) => e.stopPropagation()}
                aria-label={many ? `${c.ids.length} records, zoom in` : `Show ${recordTitle(module, byId.get(c.ids[0])!, ctx)}`}
                className={cn('absolute flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white text-[11px] font-semibold text-white shadow-md transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary', many ? 'size-8 bg-primary' : cn('size-5 bg-primary', on && 'scale-125 bg-danger'))}
                style={{ left: p.x, top: p.y }}
              >
                {many ? c.ids.length : null}
              </button>
            )
          })}
          {sel && selPoint && (() => {
            const p = toScreen(selPoint)
            return (
              <div className="absolute z-10 w-56 -translate-x-1/2 -translate-y-[calc(100%+14px)] rounded-lg border border-line bg-surface p-2.5 text-[13px] shadow-pop" style={{ left: Math.min(Math.max(p.x, 120), size.w - 120), top: p.y }} onPointerDown={(e) => e.stopPropagation()}>
                <div className="truncate font-medium">{recordTitle(module, sel, ctx)}</div>
                {selPoint.source === 'place' && <div className="mt-0.5 text-[11px] text-muted">Approximate: placed by city / country</div>}
                <Button size="xs" variant="primary" className="mt-2" onClick={() => onOpen(sel.id)}>Open record</Button>
              </div>
            )
          })()}
          <div className="absolute top-2 right-2 flex flex-col gap-1">
            <MapBtn label="Zoom in" onClick={() => zoomBy(1)}><Plus size={15} /></MapBtn>
            <MapBtn label="Zoom out" onClick={() => zoomBy(-1)}><Minus size={15} /></MapBtn>
            <MapBtn label="Show all records" onClick={fitAll}><Locate size={14} /></MapBtn>
          </div>
          <div className="pointer-events-none absolute right-0 bottom-0 rounded-tl bg-surface/80 px-1.5 py-0.5 text-[10px] text-muted">© <a className="pointer-events-auto underline" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors</div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-1.5 text-xs text-muted">
          <span>{points.length} on the map by <strong className="text-fg">{geo?.label}</strong>{unlocated.length ? ` · ${unlocated.length} without a location` : ''}</span>
          <span>Drag to pan · Ctrl + scroll or double-click to zoom</span>
        </div>
      </div>

      <aside className="rounded-xl border border-line bg-surface" aria-label="Records in view">
        <div className="border-b border-line px-3 py-2 text-[13px] font-medium">In view <span className="font-normal text-muted">({visible.length})</span></div>
        {visible.length === 0 ? <p className="p-4 text-center text-[13px] text-muted">Nothing in this part of the map. Zoom out or choose “Show all”.</p> : (
          <ul className="divide-y divide-line/70">
            {page.items.map((r) => (
              <li key={r.id} className="group/row flex items-center gap-1 px-2 py-1">
                <button type="button" onClick={() => { setSelected(r.id); const p = points.find((x) => x.id === r.id); if (p) setCam((c) => ({ ...c, center: { lat: p.lat, lng: p.lng } })) }} className={cn('flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-[13px] hover:bg-subtle focus-visible:outline-2 focus-visible:outline-primary', selected === r.id && 'bg-primary-soft')}>
                  <MapPin size={14} className="shrink-0 text-muted" /><span className="truncate">{recordTitle(module, r, ctx)}</span>
                </button>
                <button type="button" onClick={() => onOpen(r.id)} className="rounded-md px-1.5 py-1 text-xs text-link hover:bg-subtle focus-visible:outline-2 focus-visible:outline-primary">Open</button>
                <RowDelete id={r.id} onDelete={onDelete} />
              </li>
            ))}
          </ul>
        )}
        <div className="px-3 pb-3"><Pager page={page} onPage={setPage} /></div>
      </aside>
    </div>
  )
}

function MapBtn({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" aria-label={label} title={label} onClick={(e) => { e.stopPropagation(); onClick() }} onDoubleClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} className="flex size-8 items-center justify-center rounded-lg border border-line bg-surface text-fg shadow-sm hover:bg-subtle focus-visible:outline-2 focus-visible:outline-primary">{children}</button>
}
