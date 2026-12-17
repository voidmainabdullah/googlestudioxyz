import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { errorMessage } from '#/lib/api'
import { useAccountStore } from '#/stores/accountStore'
import { toast } from '#/utils/toast'
import { countBySection, discardSection, diffDraft, draftFromConfig, rebaseDraft, type Change, type OwnerDraft, type SectionId } from './draft'
import { ownerGet, ownerPost, ownerPut, type OwnerConfig } from './shared'

type Busy = null | SectionId | 'all' | 'publish'

interface OwnerDraftApi {
  cfg: OwnerConfig
  base: OwnerDraft
  draft: OwnerDraft
  update: (fn: (d: OwnerDraft) => OwnerDraft) => void
  changes: Change[]
  counts: Record<SectionId, number>
  total: number
  /** validation problems of the pending change with this id (empty when fine) */
  problemsOf: (id: string) => string[]
  busy: Busy
  unpublished: boolean
  publishedAt: string | null
  saveSection: (s: SectionId) => Promise<boolean>
  saveAll: () => Promise<boolean>
  publish: () => Promise<boolean>
  discard: (s: SectionId | 'all') => void
  /** re-read the server config (after an action that creates rows immediately) */
  refresh: () => Promise<void>
}

const Ctx = createContext<OwnerDraftApi | null>(null)
export function useOwner(): OwnerDraftApi {
  const v = useContext(Ctx)
  if (!v) throw new Error('useOwner must be used inside <OwnerDraftProvider>')
  return v
}

const CONCURRENCY = 4

/** Runs every call, never stopping at the first failure, so one bad row cannot block the rest. */
async function execute(list: Change[]): Promise<{ failed: { change: Change; message: string }[] }> {
  const failed: { change: Change; message: string }[] = []
  let next = 0
  const worker = async () => {
    while (next < list.length) {
      const change = list[next++]!
      try {
        await ownerPut(change.resource, change.body)
      } catch (e) {
        failed.push({ change, message: errorMessage(e) })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker))
  return { failed }
}

export function OwnerDraftProvider({ cfg, setCfg, children }: { cfg: OwnerConfig; setCfg: (c: OwnerConfig) => void; children: ReactNode }) {
  const base = useMemo(() => draftFromConfig(cfg), [cfg])
  const [draft, setDraft] = useState<OwnerDraft>(base)
  const baseRef = useRef(base)
  const [busy, setBusy] = useState<Busy>(null)
  const busyRef = useRef<Busy>(null)

  // a new server snapshot arrived (after a save, a reload, a created plan): keep what is still being edited, refresh the rest
  useEffect(() => {
    if (baseRef.current === base) return
    const old = baseRef.current
    baseRef.current = base
    setDraft((d) => rebaseDraft(old, base, d))
  }, [base])

  const planNames = useMemo(() => new Map(cfg.plans.map((p) => [p.id, p.display_name])), [cfg.plans])
  const featureLabels = useMemo(() => new Map(cfg.features.map((f) => [f.key, f.label])), [cfg.features])
  const changes = useMemo(() => diffDraft(base, draft, { planName: (id) => planNames.get(id) ?? id, featureLabel: (k) => featureLabels.get(k) ?? k }), [base, draft, planNames, featureLabels])
  const counts = useMemo(() => countBySection(changes), [changes])
  const total = changes.length

  useEffect(() => {
    if (total === 0) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [total])

  const update = useCallback((fn: (d: OwnerDraft) => OwnerDraft) => setDraft(fn), [])

  const refresh = useCallback(async () => {
    try {
      const fresh = await ownerGet<OwnerConfig & { ok: true }>('config')
      setCfg(fresh)
    } catch (e) {
      toast.warning('Saved, but the page could not reload', `${errorMessage(e)} Reload the page to see the latest values.`)
    }
    // the owner's own account view (plan, credits, limits) is cached client-side: make it re-read
    void useAccountStore.getState().refresh()
  }, [setCfg])

  const problemsOf = useCallback((id: string) => changes.find((c) => c.id === id)?.problems ?? [], [changes])

  const run = useCallback(
    async (scope: Busy, pick: (c: Change) => boolean, quiet = false): Promise<boolean> => {
      if (busyRef.current) return false
      const list = changes.filter(pick)
      if (list.length === 0) {
        if (!quiet) toast.info('Nothing to save', 'There are no unsaved changes here.')
        return true
      }
      const bad = list.filter((c) => c.problems.length)
      if (bad.length) {
        toast.error(`Fix ${bad.length} problem${bad.length === 1 ? '' : 's'} first`, `${bad[0]!.label}: ${bad[0]!.problems[0]}`)
        return false
      }
      busyRef.current = scope
      setBusy(scope)
      try {
        const { failed } = await execute(list)
        await refresh()
        if (failed.length === 0) {
          toast.success(list.length === 1 ? 'Saved' : `${list.length} changes saved`, 'Plan limits, credits and prices now apply to everyone.')
          return true
        }
        const saved = list.length - failed.length
        toast.error(`${failed.length} change${failed.length === 1 ? '' : 's'} could not be saved${saved ? ` (${saved} saved)` : ''}`, `${failed[0]!.change.label}: ${failed[0]!.message}`)
        return false
      } finally {
        busyRef.current = null
        setBusy(null)
      }
    },
    [changes, refresh],
  )

  const saveSection = useCallback((s: SectionId) => run(s, (c) => c.section === s), [run])
  const saveAll = useCallback(() => run('all', () => true), [run])

  const publish = useCallback(async (): Promise<boolean> => {
    if (busyRef.current) return false
    const ok = await run('publish', () => true, true)
    if (!ok) return false
    busyRef.current = 'publish'
    setBusy('publish')
    try {
      await ownerPost('pricing-publish')
      await refresh()
      toast.success('Published', 'The public pricing page now shows this version.')
      return true
    } catch (e) {
      toast.error('Could not publish', errorMessage(e))
      return false
    } finally {
      busyRef.current = null
      setBusy(null)
    }
  }, [run, refresh])

  const discard = useCallback((s: SectionId | 'all') => { setDraft((d) => discardSection(base, d, s)); toast.info('Changes discarded') }, [base])

  const value: OwnerDraftApi = {
    cfg, base, draft, update, changes, counts, total, problemsOf, busy,
    unpublished: !!cfg.pricingStatus?.unpublished, publishedAt: cfg.pricingStatus?.publishedAt ?? cfg.pricingPage?.published_at ?? null,
    saveSection, saveAll, publish, discard, refresh,
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
