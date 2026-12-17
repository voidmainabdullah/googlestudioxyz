import { useMemo } from 'react'
import type { Module } from '#/types'
import { useSettingsStore } from '#/stores/settingsStore'
import { nowIso, uid } from '#/utils/id'
import type { CustomPage, PageSection } from '../types'
import { currentWs, makeCollection, useWsCollection } from '../persist'

/**
 * Custom record pages. The built-in "Default Page" is the existing detail layout and is never stored or changed here; a custom
 * page only lists which fields go where. Values are always read from (and written to) the record itself.
 */
export const DEFAULT_PAGE = 'default'
export const useCustomPageStore = makeCollection<CustomPage>('custom-pages')

/** Preferred page per person and module: `${userId}:${moduleId}` -> page id or 'default'. */
interface PagePref { id: string; workspaceId: string; pageId: string }
export const usePagePrefStore = makeCollection<PagePref>('custom-page-prefs')

const prefKey = (moduleId: string) => `${useSettingsStore.getState().settings.currentUserId ?? 'me'}:${moduleId}`

export function useModulePages(moduleId: string | undefined): CustomPage[] {
  const all = useWsCollection(useCustomPageStore)
  return useMemo(() => all.filter((p) => p.moduleId === moduleId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [all, moduleId])
}

export function usePreferredPage(moduleId: string | undefined): string {
  const prefs = useWsCollection(usePagePrefStore)
  const pages = useModulePages(moduleId)
  const user = useSettingsStore((s) => s.settings.currentUserId ?? 'me')
  const id = prefs.find((p) => p.id === `${user}:${moduleId}`)?.pageId ?? DEFAULT_PAGE
  return id === DEFAULT_PAGE || pages.some((p) => p.id === id) ? id : DEFAULT_PAGE
}

export function setPreferredPage(moduleId: string, pageId: string) {
  const st = usePagePrefStore.getState()
  st.ensure()
  const id = prefKey(moduleId)
  if (st.items.some((p) => p.id === id)) st.update(id, { pageId })
  else st.add({ id, workspaceId: currentWs(), pageId })
}

/** A starting layout: the module's own field groups, or one "Details" section with the first fields. Pure. */
export function starterSections(m: Module): PageSection[] {
  const groups = new Map<string, string[]>()
  for (const f of [...m.fields].sort((a, b) => a.order - b.order)) {
    const g = f.group?.trim() || 'Details'
    groups.set(g, [...(groups.get(g) ?? []), f.id])
  }
  return [...groups.entries()].map(([title, fieldIds]) => ({ id: uid('sec'), title, columns: 2 as const, fieldIds }))
}

export function createCustomPage(m: Module, name: string, sections: PageSection[] = starterSections(m)): CustomPage {
  const t = nowIso()
  return useCustomPageStore.getState().add({ id: uid('cpg'), workspaceId: m.workspaceId, moduleId: m.id, name: name.trim() || 'Custom page', sections, createdAt: t, updatedAt: t })
}

export function saveCustomPage(id: string, patch: Partial<Pick<CustomPage, 'name' | 'sections'>>) {
  return useCustomPageStore.getState().update(id, patch)
}

export function duplicateCustomPage(id: string): CustomPage | null {
  const p = useCustomPageStore.getState().items.find((x) => x.id === id)
  if (!p) return null
  const t = nowIso()
  return useCustomPageStore.getState().add({ ...p, id: uid('cpg'), name: `${p.name} (copy)`, sections: p.sections.map((s) => ({ ...s, id: uid('sec'), fieldIds: [...s.fieldIds] })), createdAt: t, updatedAt: t })
}

export function deleteCustomPage(id: string) {
  useCustomPageStore.getState().remove(id)
  usePagePrefStore.getState().removeWhere((p) => p.pageId === id)
}

/** Field ids a page shows that the module no longer has are skipped when drawing; this drops them for good. Pure. */
export function cleanSections(sections: PageSection[], m: Module): PageSection[] {
  const ids = new Set(m.fields.map((f) => f.id))
  return sections.map((s) => ({ ...s, fieldIds: s.fieldIds.filter((f) => ids.has(f)) }))
}
