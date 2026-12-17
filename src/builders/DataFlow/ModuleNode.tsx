import { memo, useEffect, useRef } from 'react'
import { ArrowDownLeft, ArrowUpRight, ChevronDown, ChevronUp, ExternalLink, Link2, Search, Sigma, Shuffle } from 'lucide-react'
import { Icon } from '#/components/ui/Icon'
import { FIELD_TYPE_MAP } from '#/utils/fieldTypes'
import { cn } from '#/utils/id'
import type { CanvasField, CanvasNode, ConnectionCheck, FlowStatus } from './model/types'
import { COMPACT_H, HEAD_H, MAX_ROWS, ROW_H, SEARCH_H, THEAD_H, nodeSize } from './model/layout'

export const STATUS_META: Record<FlowStatus, { label: string; color: string }> = {
  active: { label: 'Active', color: '#34a853' },
  paused: { label: 'Paused', color: '#f9ab00' },
  error: { label: 'Needs attention', color: '#ea4335' },
  idle: { label: 'No flows', color: '#9aa0a6' },
}

/** Fields shown in an expanded node for its own search box (anchors use the same list). */
export function visibleFields(fields: CanvasField[], q: string): CanvasField[] {
  const n = q.trim().toLowerCase()
  if (!n) return fields
  return fields.filter((f) => f.label.toLowerCase().includes(n) || f.type.toLowerCase().includes(n) || (FIELD_TYPE_MAP[f.type]?.label ?? '').toLowerCase().includes(n))
}

export interface NodeConnectState {
  /** a connection is being made from this field key (moduleId.fieldId) */
  sourceKey: string
  /** the target field under the pointer and whether it may be connected */
  over?: { key: string; check: ConnectionCheck }
}

interface Props {
  node: CanvasNode
  x: number
  y: number
  expanded: boolean
  selected: boolean
  dimmed: boolean
  canEdit: boolean
  dragging: boolean
  fieldQuery: string
  scrollTop: number
  /** field to highlight (search result or selected mapping end) */
  focusFieldIds: Set<string>
  connect: NodeConnectState | null
  onFieldQuery: (id: string, q: string) => void
  onScroll: (id: string, top: number) => void
  onToggle: (id: string) => void
  onNodePointerDown: (e: React.PointerEvent, id: string) => void
  onNodeKey: (e: React.KeyboardEvent, id: string) => void
  onOpen: (id: string) => void
  onHandleDown: (e: React.PointerEvent, moduleId: string, fieldId: string) => void
  onPickTarget: (moduleId: string, fieldId: string) => void
  onHoverNode: (id: string | null) => void
  onHoverField: (moduleId: string, fieldId: string | null) => void
}

const typeLabel = (t: string) => FIELD_TYPE_MAP[t as keyof typeof FIELD_TYPE_MAP]?.label ?? t

export const ModuleNode = memo(function ModuleNode(p: Props) {
  const { node, expanded, connect } = p
  const fields = visibleFields(node.fields, p.fieldQuery)
  const size = nodeSize(expanded, fields.length)
  const st = STATUS_META[node.status]
  const tableRef = useRef<HTMLDivElement>(null)
  const connecting = !!connect
  const isSourceNode = !!connect && connect.sourceKey.startsWith(`${node.id}.`)

  useEffect(() => {
    if (tableRef.current && Math.abs(tableRef.current.scrollTop - p.scrollTop) > 1) tableRef.current.scrollTop = p.scrollTop
  }, [p.scrollTop, expanded])

  // bring a field picked from the global search into view
  const focusKey = [...p.focusFieldIds].join('|')
  useEffect(() => {
    if (!expanded || !focusKey) return
    const i = fields.findIndex((f) => p.focusFieldIds.has(f.id))
    if (i < 0) return
    const top = i * ROW_H
    const cur = p.scrollTop
    if (top < cur || top + ROW_H > cur + MAX_ROWS * ROW_H) p.onScroll(node.id, Math.max(0, top - ROW_H * 2))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey, expanded])

  const relText = `${node.relOut} out · ${node.relIn} in`

  return (
    <div
      data-node
      data-node-id={node.id}
      role="group"
      tabIndex={0}
      aria-label={`${node.name} module. ${node.records} records, ${node.fields.length} fields. ${st.label}.`}
      aria-expanded={expanded}
      className={cn(
        'group/node absolute flex flex-col rounded-xl border bg-surface text-fg shadow-sm outline-none transition-[box-shadow,opacity,width] duration-150 focus-visible:ring-2 focus-visible:ring-primary/50',
        p.canEdit ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
        p.selected ? 'border-primary ring-2 ring-primary/30' : 'border-line',
        p.dimmed && 'opacity-35',
        p.dragging && 'z-20 shadow-pop',
        expanded && 'z-10',
        connecting && !isSourceNode && !expanded && 'ring-2 ring-dashed ring-primary/25',
      )}
      style={{ left: p.x, top: p.y, width: size.w, height: size.h }}
      onPointerDown={(e) => p.onNodePointerDown(e, node.id)}
      onPointerEnter={() => connecting && p.onHoverNode(node.id)}
      onPointerLeave={() => connecting && p.onHoverNode(null)}
      onKeyDown={(e) => p.onNodeKey(e, node.id)}
      onDoubleClick={(e) => { if (!(e.target as Element).closest('[data-row],input')) p.onOpen(node.id) }}
    >
      {/* header: always the same, so collapsing never moves what you were looking at */}
      <div className="flex shrink-0 items-start gap-2.5 px-3 pt-2.5" style={{ height: expanded ? HEAD_H : COMPACT_H - 30 }}>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg text-white" style={{ background: node.color || 'var(--primary)' }}><Icon name={node.icon} size={15} /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] leading-5 font-semibold" title={node.name}>{node.name}</span>
          <span className="block truncate text-[11px] text-muted" data-testid="node-stats">
            {node.records.toLocaleString()} record{node.records === 1 ? '' : 's'} · {node.fields.length} field{node.fields.length === 1 ? '' : 's'}
          </span>
        </span>
        <button type="button" data-open aria-label={`Open ${node.name} records`} title="Open records" onClick={() => p.onOpen(node.id)} className="rounded-md p-1 text-muted opacity-0 transition group-hover/node:opacity-100 group-focus-within/node:opacity-100 hover:bg-subtle hover:text-fg focus:opacity-100"><ExternalLink size={13} /></button>
        <button
          type="button"
          data-toggle
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${node.name}`}
          aria-expanded={expanded}
          title={expanded ? 'Collapse' : 'Show fields'}
          onClick={() => p.onToggle(node.id)}
          className="rounded-md p-1 text-muted hover:bg-subtle hover:text-fg"
        >{expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</button>
      </div>

      {!expanded && (
        <div className="flex h-[30px] shrink-0 items-center gap-2 border-t border-line px-3 text-[11px] text-muted">
          <span className="inline-flex items-center gap-1" title={`Relationships: ${relText}`} aria-label={`Relationships: ${relText}`}>
            <Link2 size={12} className={node.relOut + node.relIn ? 'text-fg' : ''} />{node.relOut + node.relIn}
          </span>
          <span className="inline-flex items-center gap-1" title="Mapped fields"><Shuffle size={12} />{node.fields.filter((f) => f.mapped).length}</span>
          <span className="inline-flex items-center gap-1" title="Calculated fields"><Sigma size={12} />{node.fields.filter((f) => f.computed).length}</span>
          <span className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5" data-testid="node-status" data-status={node.status}>
            <span className="size-1.5 rounded-full" style={{ background: st.color }} />{st.label}
          </span>
        </div>
      )}

      {expanded && (
        <>
          <div className="flex shrink-0 items-center gap-2 px-2.5" style={{ height: SEARCH_H }}>
            <label className="relative min-w-0 flex-1">
              <Search size={12} className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-muted" />
              <input
                type="search"
                value={p.fieldQuery}
                onChange={(e) => p.onFieldQuery(node.id, e.target.value)}
                onPointerDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
                placeholder="Search fields"
                aria-label={`Search fields in ${node.name}`}
                className="h-7 w-full rounded-md border border-line bg-subtle/60 pr-2 pl-6 text-[12px] outline-none placeholder:text-muted focus:border-primary"
              />
            </label>
            <span className="inline-flex shrink-0 items-center gap-1 text-[10px] text-muted" data-testid="node-status" data-status={node.status}>
              <span className="size-1.5 rounded-full" style={{ background: st.color }} />{st.label}
            </span>
          </div>
          <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_74px_44px_30px] items-center border-y border-line bg-subtle/60 px-[18px] text-[10px] font-medium tracking-wide text-muted uppercase" style={{ height: THEAD_H }} aria-hidden>
            <span>Field</span><span>Type</span><span className="text-center">In/Out</span><span className="text-center">Fx</span>
          </div>
          <div
            ref={tableRef}
            role="table"
            aria-label={`${node.name} fields`}
            className="scroll-thin min-h-0 flex-1 overflow-y-auto overscroll-contain"
            onScroll={(e) => p.onScroll(node.id, e.currentTarget.scrollTop)}
            onWheel={(e) => e.stopPropagation()}
          >
            {fields.length === 0 && <div className="px-3 text-[12px] text-muted" style={{ lineHeight: `${ROW_H}px` }}>No fields match</div>}
            {fields.map((f) => {
              const key = `${node.id}.${f.id}`
              const over = connect?.over?.key === key ? connect.over.check : null
              const isSource = connect?.sourceKey === key
              return (
                <div
                  key={f.id}
                  role="row"
                  data-row
                  data-field-target={key}
                  aria-label={f.label}
                  title={over ? [...over.errors, ...over.warnings].join('\n') || 'Release to connect' : undefined}
                  className={cn(
                    'relative grid grid-cols-[minmax(0,1fr)_74px_44px_30px] items-center px-[18px] text-[12px]',
                    p.focusFieldIds.has(f.id) && 'bg-primary-soft',
                    isSource && 'bg-primary-soft',
                    over && (over.ok ? 'bg-[#34a853]/15 outline outline-1 outline-[#34a853]' : 'bg-[#ea4335]/12 outline outline-1 outline-[#ea4335]'),
                    connecting && !isSource ? 'cursor-copy hover:bg-subtle' : 'hover:bg-subtle/70',
                  )}
                  style={{ height: ROW_H }}
                  onPointerEnter={() => connecting && p.onHoverField(node.id, f.id)}
                  onPointerLeave={() => connecting && p.onHoverField(node.id, null)}
                  onClick={(e) => { if (connecting && !isSource) { e.stopPropagation(); p.onPickTarget(node.id, f.id) } }}
                >
                  {p.canEdit && (
                    <button
                      type="button"
                      data-handle="in"
                      aria-label={`Connect to ${f.label}`}
                      title={connecting ? `Connect to ${f.label}` : 'Drop a connection here'}
                      disabled={!connecting || isSource}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => { e.stopPropagation(); p.onPickTarget(node.id, f.id) }}
                      className={cn('absolute top-1/2 left-[3px] size-[11px] -translate-y-1/2 rounded-full border-2 bg-surface transition', connecting && !isSource ? 'border-primary scale-125' : 'border-line-strong')}
                    />
                  )}
                  <span role="cell" className="flex min-w-0 items-center gap-1.5">
                    {f.relationTo && <Link2 size={11} className="shrink-0 text-muted" aria-label="relationship" />}
                    <span className="truncate font-medium">{f.label}</span>
                  </span>
                  <span role="cell" className="truncate text-[11px] text-muted">{typeLabel(f.type)}</span>
                  <span role="cell" className="flex items-center justify-center gap-1 text-[10px] tabular-nums text-muted" aria-label={`${f.incoming} incoming, ${f.outgoing} outgoing`}>
                    <span className={cn('inline-flex items-center', f.incoming > 0 && 'text-fg')}><ArrowDownLeft size={10} />{f.incoming}</span>
                    <span className={cn('inline-flex items-center', f.outgoing > 0 && 'text-fg')}><ArrowUpRight size={10} />{f.outgoing}</span>
                  </span>
                  <span role="cell" className="flex items-center justify-center gap-0.5 text-muted">
                    {f.computed && <Sigma size={11} className="text-[#f9ab00]" aria-label="formula or calculation" />}
                    {f.mapped && <Shuffle size={11} className="text-primary" aria-label="mapped" />}
                  </span>
                  {p.canEdit && (
                    <button
                      type="button"
                      data-handle="out"
                      aria-label={`Connect from ${f.label}`}
                      title="Drag onto a field of another module, or click and then click the target field"
                      onPointerDown={(e) => p.onHandleDown(e, node.id, f.id)}
                      className={cn('absolute top-1/2 right-[3px] size-[11px] -translate-y-1/2 cursor-crosshair rounded-full border-2 bg-surface transition hover:scale-125 hover:border-primary', isSource ? 'border-primary bg-primary' : 'border-line-strong')}
                    />
                  )}
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
})
