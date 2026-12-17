/**
 * Context-aware actions: the registry the three-dot menus are built from, and the bus actions are dispatched through.
 *
 *   registerAction({ id, label, icon, group })        add a menu entry (no per-module code)
 *   registerActionHandler('invoice', (ctx) => ...)     own an action: open your editor, linked to ctx.record
 *   dispatchAction('invoice', recordContext(module, record))
 */
export * from './types'
export { registerAction, getAction, allActions, actionsFor, resolveActions, searchActions, contextKindFor, defaultPrefs, DEFAULT_ACTIONS, prefsKey, subscribeRegistry, registryVersion, type ResolvedAction } from './registry'
export { registerActionHandler, hasActionHandler, dispatchAction, recordContext, findTargetModule, linkValues, type DispatchOutcome, type DispatchOptions } from './bus'
