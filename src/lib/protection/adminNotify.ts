import { create } from 'zustand'
import type { ID } from '#/types'
import type { Severity } from './policy'

/**
 * Admin notification hook. Protected actions call `notifyAdmins`; any module (a notifications centre, email or Slack
 * connector...) subscribes with `onAdminNotification`. The server side is the `notify_admins` flag on the audit entry,
 * which owners can read. Notices also collect here so an admin on this device can see them.
 */
export interface AdminNotice {
  id: string
  at: string
  title: string
  message: string
  severity: Severity
  action: string
  workspaceId?: ID
  actorId?: ID
  auditId?: string
}

export type AdminNoticeHandler = (n: AdminNotice) => void | Promise<void>

const handlers = new Set<AdminNoticeHandler>()

export const useAdminNotices = create<{ items: AdminNotice[]; markAllRead: () => void; unread: number }>((set) => ({
  items: [],
  unread: 0,
  markAllRead: () => set({ unread: 0 }),
}))

/** Subscribe to admin notifications. Returns the unsubscribe function. */
export function onAdminNotification(handler: AdminNoticeHandler): () => void {
  handlers.add(handler)
  return () => handlers.delete(handler)
}

export function notifyAdmins(n: Omit<AdminNotice, 'id' | 'at'>): AdminNotice {
  const notice: AdminNotice = { ...n, id: `adm_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: new Date().toISOString() }
  useAdminNotices.setState((s) => ({ items: [notice, ...s.items].slice(0, 100), unread: s.unread + 1 }))
  for (const h of handlers) {
    try {
      void h(notice)
    } catch (e) {
      console.error('[protection] admin notification handler failed', e)
    }
  }
  return notice
}
