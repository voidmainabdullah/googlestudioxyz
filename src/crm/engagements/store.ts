import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useSettingsStore } from '#/stores/settingsStore'
import { logActivity } from '#/stores/activityStore'
import { nowIso, uid } from '#/utils/id'
import type { Engagement, EngagementKind, Ref } from '../types'
import { currentWs, makeCollection } from '../persist'
import { associate, dropRef } from '../relations/store'

export const useEngagementStore = makeCollection<Engagement>('engagements')

export const ENGAGEMENT_META: Record<EngagementKind, { label: string; icon: string; color: string; verb: string }> = {
  note: { label: 'Note', icon: 'NotebookText', color: '#f59e0b', verb: 'Added a note' },
  email: { label: 'Email', icon: 'Mail', color: '#3b82f6', verb: 'Logged an email' },
  call: { label: 'Call', icon: 'Phone', color: '#22c55e', verb: 'Logged a call' },
  meeting: { label: 'Meeting', icon: 'CalendarCheck', color: '#8b5cf6', verb: 'Logged a meeting' },
  whatsapp: { label: 'WhatsApp', icon: 'MessageSquare', color: '#25d366', verb: 'Logged a WhatsApp message' },
  sms: { label: 'SMS', icon: 'Smartphone', color: '#06b6d4', verb: 'Logged an SMS' },
  linkedin: { label: 'LinkedIn message', icon: 'Send', color: '#0a66c2', verb: 'Logged a LinkedIn message' },
  postal: { label: 'Postal mail', icon: 'Inbox', color: '#64748b', verb: 'Logged postal mail' },
}

export type EngagementInput = Omit<Engagement, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt' | 'createdBy'>

function logOnRecords(links: Ref[], text: string) {
  const records = useRecordStore.getState().records
  for (const l of links) {
    if (l.kind !== 'record') continue
    const r = records.find((x) => x.id === l.id)
    const m = r && useModuleStore.getState().modules.find((x) => x.id === r.moduleId)
    if (r && m) logActivity({ workspaceId: r.workspaceId, action: 'engagement_logged', entity: 'record', moduleId: m.id, recordId: r.id, description: text })
  }
}

/** Create an engagement and link it to every given ref (records, deals, invoices…). */
export function logEngagement(input: EngagementInput, links: Ref[]): Engagement {
  const t = nowIso()
  const e = useEngagementStore.getState().add({ ...input, id: uid('eng'), workspaceId: currentWs(), createdAt: t, updatedAt: t, createdBy: useSettingsStore.getState().settings.currentUserId })
  for (const l of links) associate({ kind: 'engagement', id: e.id }, l)
  const meta = ENGAGEMENT_META[e.kind]
  logOnRecords(links, `${e.scheduled ? `Scheduled a ${meta.label.toLowerCase()}` : meta.verb}: ${e.subject}`)
  return e
}

export function updateEngagement(id: string, patch: Partial<EngagementInput>) {
  return useEngagementStore.getState().update(id, patch)
}

export function deleteEngagement(id: string) {
  useEngagementStore.getState().remove(id)
  dropRef({ kind: 'engagement', id })
}
