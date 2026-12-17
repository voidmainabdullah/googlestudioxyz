import type { Blueprint, PatchOp } from '#/genius/blueprint/schema'
import { applyOps } from '#/genius/compiler/apply'
import type { ConfigModel } from '#/genius/config/model'
import { seedRecords, tryBuildPreviewWorld, worldFromProject, type PreviewWorld } from '#/genius/preview/world'

/**
 * What Studio hands to the preview: the generated CRM as a "world" (see genius/preview/world.ts: the compiled modules, forms and
 * views, plus typed sample records) and a short list of its pages for the page menu. The preview itself renders the real app
 * components from the world inside the preview frame; nothing here is ever written to a workspace.
 */
export interface PModule { id: string; plural: string; icon: string; group: string }
export interface PApp {
  name: string
  /** the pages of the page menu, by the ids the AI knows */
  modules: PModule[]
  /** the generated app; null when the design could not be compiled (then `error` says why) */
  world: PreviewWorld | null
  error?: string
}

function appOf(world: PreviewWorld): PApp {
  const mods = new Map(world.config.modules.map((m) => [m.id, m]))
  const modules: PModule[] = []
  for (const g of world.nav) {
    for (const id of g.moduleIds) {
      const m = mods.get(id)
      if (m) modules.push({ id: world.aiIds[id] ?? id, plural: m.name, icon: m.icon, group: g.label })
    }
  }
  return { name: world.name, modules, world }
}

/** A design that is not published yet: compiled with the same code publishing uses, so the preview shows exactly what would be created. */
export function fromBlueprint(bp: Blueprint): PApp {
  const { world, error } = tryBuildPreviewWorld(bp)
  if (!world) return { name: bp.meta.name, modules: [], world: null, error: plainError(error) }
  try {
    return appOf(world)
  } catch (e) {
    return { name: bp.meta.name, modules: [], world: null, error: plainError(e) }
  }
}

/** A thrown value as one short, readable sentence (never a stack, never an object dump). */
export function plainError(e: unknown): string {
  const m = (e instanceof Error ? e.message : typeof e === 'string' ? e : '').replace(/\s+/g, ' ').trim()
  return (m || 'The design could not be previewed').slice(0, 240)
}

/**
 * A project that is already published (its real modules, with sample records: the person's own records never go to the preview).
 * `pending` are the operations of a change that is waiting to be applied; the preview shows the project as it would look then.
 */
export function fromProject(name: string, cfg: ConfigModel, pending?: PatchOp[]): PApp {
  // a project whose data is odd must show a reason in the preview, never take the whole Studio page down with a thrown error
  try {
    return projectApp(name, cfg, pending)
  } catch (e) {
    return { name, modules: [], world: null, error: plainError(e) }
  }
}

function projectApp(name: string, cfg: ConfigModel, pending?: PatchOp[]): PApp {
  let base = cfg
  if (pending?.length) {
    try {
      base = applyOps(cfg, pending, { workspaceId: cfg.workspaceId, projectId: 'prj_preview', actorUserId: 'preview', now: new Date().toISOString() }).config
    } catch {
      base = cfg
    }
  }
  const { records, modules } = seedRecords(base)
  return appOf(worldFromProject(name, { ...base, modules }, records))
}

/** The latest preview, handed to the standalone /preview tab through this browser's storage. */
export const PREVIEW_KEY = 'sortblink:preview'

/**
 * The same preview with fewer sample rows per module (never fewer than 3, so every screen still has something to show).
 * Used when the whole preview does not fit in the browser's storage: the rows are only illustrative.
 */
export function trimPreview(app: PApp, perModule: number): PApp {
  const world = app.world
  if (!world) return app
  const seen = new Map<string, number>()
  const records = world.records.filter((r) => {
    const n = (seen.get(r.moduleId) ?? 0) + 1
    seen.set(r.moduleId, n)
    return n <= Math.max(3, perModule)
  })
  return { ...app, world: { ...world, records } }
}

/**
 * Hand the preview to the standalone /preview tab through this browser's storage. A big design can be larger than the space that is
 * left, so it is tried whole, then with fewer sample rows. Returns what happened so the caller can say so instead of doing nothing.
 */
export function stashPreview(app: PApp): boolean {
  const rows = app.world ? Math.max(0, ...[...new Set(app.world.records.map((r) => r.moduleId))].map((id) => app.world!.records.filter((r) => r.moduleId === id).length)) : 0
  for (const per of [rows, 6, 3]) {
    try {
      // the old copy is released first: it is about to be replaced and would otherwise count against the space
      localStorage.removeItem(PREVIEW_KEY)
      localStorage.setItem(PREVIEW_KEY, JSON.stringify(per === rows ? app : trimPreview(app, per)))
      return true
    } catch {
      /* out of space or storage blocked: try the smaller one */
    }
  }
  return false
}

/** Read what `stashPreview` left. `undefined`: nothing stashed; `null`: it is there but unreadable. */
export function readStashedPreview(): PApp | null | undefined {
  try {
    const raw = localStorage.getItem(PREVIEW_KEY)
    if (!raw) return undefined
    const v = JSON.parse(raw) as PApp | null
    return v && typeof v === 'object' && (v.world || v.error) ? v : null
  } catch {
    return null
  }
}
