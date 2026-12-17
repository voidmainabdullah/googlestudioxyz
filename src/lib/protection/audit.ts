import { create } from 'zustand'
import type { Activity, ID } from '#/types'
import { getSupabase, isSupabaseConfigured, useAuthStore } from '#/genius/auth/authStore'
import { logActivity } from '#/stores/activityStore'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import { readJson, writeJson } from '#/services/storage/storageService'
import { uid } from '#/utils/id'
import type { Severity } from './policy'

/**
 * Audit log for important changes. Every entry lands in the workspace activity history straight away (what the History
 * pages read), and, for a signed-in user, in the append-only `crm_audit_events` table (migration 0101). Entries that
 * could not reach the server wait in this browser and are retried on the next write.
 */
export interface AuditEvent {
  action: string
  entity: Activity['entity']
  summary: string
  entityId?: string
  moduleId?: ID
  workspaceId?: ID
  severity?: Severity
  details?: Record<string, unknown>
  notifyAdmins?: boolean
}

export interface AuditEntry extends AuditEvent {
  id: string
  at: string
  severity: Severity
  /** where it was written: the server copy may be pending or need setup */
  remote: 'saved' | 'pending' | 'setup_required' | 'local_only'
}

export const AUDIT_MIGRATION = 'supabase/migrations/0101_crm_audit_events.sql'
const QUEUE_KEY = 'audit-queue'
const MAX_QUEUE = 500

interface AuditState {
  recent: AuditEntry[]
  setupMissing: string[]
}

export const useAuditStore = create<AuditState>(() => ({ recent: [], setupMissing: [] }))

type Row = { action: string; entity: string; entity_id: string | null; module_id: string | null; workspace_id: string | null; severity: Severity; summary: string; details: Record<string, unknown>; notify_admins: boolean; client_event_id: string }

const toRow = (e: AuditEntry): Row => ({
  action: e.action.slice(0, 80),
  entity: e.entity,
  entity_id: e.entityId ?? null,
  module_id: e.moduleId ?? null,
  workspace_id: e.workspaceId ?? null,
  severity: e.severity,
  summary: e.summary.slice(0, 2000),
  details: e.details ?? {},
  notify_admins: !!e.notifyAdmins,
  client_event_id: e.id,
})

function remoteReady(): boolean {
  if (typeof window === 'undefined' || !isSupabaseConfigured()) return false
  const a = useAuthStore.getState()
  return a.status === 'signedIn' && !!a.userId && useAuditStore.getState().setupMissing.length === 0
}

let flushing = false
async function flushQueue() {
  if (flushing || !remoteReady()) return
  const queue = readJson<Row[]>(QUEUE_KEY, [])
  if (!queue.length) return
  flushing = true
  try {
    const { error } = await getSupabase().from('crm_audit_events').upsert(queue, { onConflict: 'actor_id,client_event_id', ignoreDuplicates: true })
    if (!error) {
      writeJson(QUEUE_KEY, [])
      const ids = new Set(queue.map((r) => r.client_event_id))
      useAuditStore.setState((s) => ({ recent: s.recent.map((e) => (ids.has(e.id) ? { ...e, remote: 'saved' } : e)) }))
    } else if (error.code === '42P01' || error.code === 'PGRST205' || /does not exist|schema cache/i.test(error.message)) {
      useAuditStore.setState((s) => ({ setupMissing: [AUDIT_MIGRATION], recent: s.recent.map((e) => (e.remote === 'pending' ? { ...e, remote: 'setup_required' } : e)) }))
    }
  } catch {
    /* offline: the queue stays for the next write */
  } finally {
    flushing = false
  }
}

/** Record an important change. Returns the entry (with its id) at once; the server write happens in the background. */
export function writeAudit(event: AuditEvent): AuditEntry {
  const workspaceId = event.workspaceId ?? useWorkspaceStore.getState().currentId ?? undefined
  const signedIn = typeof window !== 'undefined' && isSupabaseConfigured() && useAuthStore.getState().status === 'signedIn'
  const entry: AuditEntry = {
    ...event,
    workspaceId,
    id: uid('aud'),
    at: new Date().toISOString(),
    severity: event.severity ?? 'info',
    remote: !signedIn ? 'local_only' : useAuditStore.getState().setupMissing.length ? 'setup_required' : 'pending',
  }
  if (workspaceId) logActivity({ workspaceId, action: `audit:${entry.action}`, entity: entry.entity, moduleId: entry.moduleId, recordId: entry.entity === 'record' ? entry.entityId : undefined, description: entry.summary })
  useAuditStore.setState((s) => ({ recent: [entry, ...s.recent].slice(0, 200) }))
  if (signedIn) {
    const queue = readJson<Row[]>(QUEUE_KEY, [])
    writeJson(QUEUE_KEY, [...queue, toRow(entry)].slice(-MAX_QUEUE))
    void flushQueue()
  }
  return entry
}
