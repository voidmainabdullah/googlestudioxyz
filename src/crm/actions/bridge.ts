import { hasActionHandler, registerActionHandler } from '#/lib/actions'
import { listRecordActions, runRecordAction } from './registry'

/** Owned by other areas (tasks / calendar) when they register a handler; the CRM's dialog is only the fallback then. */
const DEFER = new Set(['task', 'meeting'])

/**
 * Lets the shared three-dot actions menu (src/lib/actions) run the CRM's record actions: same ids, so "Invoice" in that menu
 * opens the invoice editor linked to the record. Actions the CRM does not own fall through to the menu's own fallbacks.
 */
export function bridgeRecordActions(): () => void {
  const ids = listRecordActions().map((a) => a.id).filter((id) => !(DEFER.has(id) && hasActionHandler(id)))
  const offs = ids.map((id) => registerActionHandler(id, (ctx) => (ctx.record ? runRecordAction(id, ctx.record) : false)))
  return () => offs.forEach((off) => off())
}
