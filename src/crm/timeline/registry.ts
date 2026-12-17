import { useSyncExternalStore } from 'react'
import type { CrmRecord } from '#/types'
import type { Ref } from '../types'

/**
 * The shared activity timeline. Built-in entries come from the record history, engagements, billing objects, documents and linked
 * tasks; any other part of the app can add its own entries (tickets, bookings, messages…) with `registerTimelineSource`.
 */
export interface TimelineItem {
  id: string
  at: string
  /** filter group: note, email, call, meeting, whatsapp, sms, linkedin, postal, task, billing, document, history, or a custom one */
  kind: string
  icon: string
  color: string
  title: string
  body?: string
  meta?: string
  /** what opens when the entry is clicked */
  ref?: Ref
  /** the entry is about a linked record, not this one */
  viaRecordId?: string
  upcoming?: boolean
}

export interface TimelineSourceInput {
  record: CrmRecord
  /** the record plus (when "include linked" is on) its linked records */
  recordIds: string[]
}

export type TimelineSource = (input: TimelineSourceInput) => TimelineItem[]

const sources = new Map<string, TimelineSource>()
const listeners = new Set<() => void>()
let version = 0

export function registerTimelineSource(id: string, source: TimelineSource): () => void {
  sources.set(id, source)
  notifyTimelineChanged()
  return () => {
    if (sources.get(id) === source) sources.delete(id)
    notifyTimelineChanged()
  }
}

/** Call after your own data changed so open timelines re-read your source. */
export function notifyTimelineChanged() {
  version++
  listeners.forEach((l) => l())
}

export function externalTimeline(input: TimelineSourceInput): TimelineItem[] {
  const out: TimelineItem[] = []
  for (const [id, fn] of sources) {
    try {
      out.push(...fn(input).map((i) => ({ ...i, id: `${id}:${i.id}` })))
    } catch (e) {
      console.error(`timeline source "${id}" failed`, e)
    }
  }
  return out
}

export function useTimelineVersion(): number {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => version, () => version)
}

/** Newest first; upcoming (scheduled) entries first of all. Pure. */
export function sortTimeline(items: TimelineItem[]): TimelineItem[] {
  return [...items].sort((a, b) => (a.upcoming === b.upcoming ? b.at.localeCompare(a.at) : a.upcoming ? -1 : 1))
}

/** Also linked-section counts can be contributed (e.g. Tickets) — a section other parts of the app add to record pages. */
export interface RecordSectionSpec {
  id: string
  title: string
  icon: string
  /** which record roles show it (default all) */
  roles?: string[]
  render: (input: { record: CrmRecord }) => React.ReactNode
}
const sections = new Map<string, RecordSectionSpec>()
export function registerRecordSection(spec: RecordSectionSpec): () => void {
  sections.set(spec.id, spec)
  notifyTimelineChanged()
  return () => {
    if (sections.get(spec.id) === spec) sections.delete(spec.id)
    notifyTimelineChanged()
  }
}
export const recordSections = () => [...sections.values()]
