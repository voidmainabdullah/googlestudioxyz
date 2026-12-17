import { readPref } from '#/utils/legacyKeys'

/** which saved view each module was last showing, kept in this browser (like the sidebar and theme choices) */
export const moduleViewKey = (moduleId: string) => `genicrm:module-view:${moduleId}`

export function readModuleView(moduleId: string): string | null {
  try {
    return readPref(moduleViewKey(moduleId))
  } catch {
    return null
  }
}

export function writeModuleView(moduleId: string, viewId: string) {
  try {
    localStorage.setItem(moduleViewKey(moduleId), viewId)
  } catch { /* storage blocked: the choice just is not remembered */ }
}
