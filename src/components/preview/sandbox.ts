import type { Workspace, User } from '#/types'
import { PREVIEW_USER_ID, type PreviewWorld } from '#/genius/preview/world'
import { defaultRoles, defaultSettings } from '#/services/storage/settingsStorage'
import { enableFileSandbox } from '#/services/storage/fileStorage'
import { useSettingsStore } from '#/stores/settingsStore'
import { useUserStore } from '#/stores/userStore'
import { useWorkspaceStore } from '#/stores/workspaceStore'
import { useModuleStore } from '#/stores/moduleStore'
import { useRecordStore } from '#/stores/recordStore'
import { useActivityStore } from '#/stores/activityStore'
import { useUiStore } from '#/stores/uiStore'
import { useFormStore, useViewStore, useDashboardStore, useWorkflowStore, useRunStore, useDataFlowStore } from '#/stores/collections'

/**
 * The preview frame's private copy of the app. The stores the real components read are module singletons of THIS document
 * only; the frame never calls `initApp`, so nothing here is ever loaded from or autosaved to the user's workspace. Two more
 * guards make that a rule rather than a habit: writes to the app's own `crm:` localStorage keys are dropped, and uploaded
 * files stay in memory.
 */
let guarded = false

/** Drop every write to the app's own storage keys for the life of this document. Idempotent. */
export function guardStorage() {
  if (guarded || typeof window === 'undefined') return
  guarded = true
  try {
    const proto = Storage.prototype
    const set = proto.setItem
    const remove = proto.removeItem
    const own = (k: unknown) => typeof k === 'string' && (k.startsWith('crm:') || k.startsWith('sortblink:') || k === 'genicrm:sidebar-collapsed')
    proto.setItem = function (this: Storage, k: string, v: string) {
      if (own(k)) return
      return set.call(this, k, v)
    }
    proto.removeItem = function (this: Storage, k: string) {
      if (own(k)) return
      return remove.call(this, k)
    }
  } catch {
    /* a browser that forbids patching Storage still never loads or autosaves here: the stores are not persisted without initApp */
  }
  enableFileSandbox()
}

const now = () => new Date().toISOString()

/** Replace everything in the frame's stores with this world (used for the first load and for every refresh). */
export function loadWorld(world: PreviewWorld) {
  guardStorage()
  const user: User = { id: PREVIEW_USER_ID, name: 'Alex Morgan', email: 'alex@example.com', roleId: 'role_owner', color: '#8ab4f8', createdAt: now() }
  const ws: Workspace = { id: world.workspaceId, name: world.name, icon: 'Briefcase', color: '#4f46e5', kind: 'project', createdAt: now(), updatedAt: now() }
  useUserStore.getState().setAll([user], defaultRoles())
  useSettingsStore.getState().setAll({ ...defaultSettings(), currentUserId: user.id, currentWorkspaceId: world.workspaceId })
  useWorkspaceStore.getState().setAll([ws], ws.id)
  useModuleStore.getState().setAll(world.config.modules)
  useFormStore.getState().setAll(world.config.forms)
  useViewStore.getState().setAll(world.config.views)
  useDashboardStore.getState().setAll(world.config.dashboards)
  useWorkflowStore.getState().setAll([])
  useDataFlowStore.getState().setAll([])
  useRunStore.getState().setAll([])
  useRecordStore.getState().setAll(world.records)
  useActivityStore.getState().setAll([])
  useWorkspaceStore.getState().setReady(true)
  const ui = useUiStore.getState()
  ui.startNewRecord(null)
  ui.closeRecord()
}
