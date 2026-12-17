/**
 * Resource limits, in one place. There are two different things, and they must not be confused:
 *
 *  - PLATFORM CEILINGS (`limits()`): safety bounds on one request's size (a payload that large is a bug or an attack, not a design).
 *    They are far above what a real business needs and can be changed per deployment (`configureLimits`, or the GENIUS_LIMIT_*
 *    environment variables read by the server). Nothing about the size of a CRM, its modules, fields, relationships or records is
 *    capped below them: bigger work is cut into batches, waves and pages instead of being refused.
 *  - GENERATION BUDGET (`generationBudget()`): how much one MODEL RESPONSE is asked to design. It is guidance to the model (a single
 *    answer has a physical output size), not a limit on the system: a larger request is built in several responses (batches).
 *
 * Anything that loops over many items (executing a plan, writing records, scanning a module) uses `chunk` / `paginate` from
 * src/lib/batch.ts with the page and wave sizes below, and runs at most `concurrency` things at once.
 */
export interface ResourceLimits {
  modules: number
  fieldsPerModule: number
  relationships: number
  forms: number
  views: number
  pipelines: number
  workflows: number
  formulas: number
  dashboards: number
  componentsPerDashboard: number
  roles: number
  options: number
  patchOps: number
  testsPerFormula: number
  /** operations in one plan (a plan runs in waves, so this is a payload bound, not a design limit) */
  opsPerPlan: number
  /** records created by one `records.create` operation */
  recordsPerOp: number
  /** operations executed per wave: a wave is verified by reading it back before the next one starts */
  waveSize: number
  /** actions executed at the same time */
  concurrency: number
  /** rows per page when reading many */
  pageSize: number
  /** items per database write call (the database accepts at most this many in one call) */
  writeBatch: number
}

const DEFAULTS: ResourceLimits = {
  modules: 5000, fieldsPerModule: 2000, relationships: 20000, forms: 5000, views: 20000, pipelines: 1000, workflows: 5000, formulas: 10000,
  dashboards: 2000, componentsPerDashboard: 200, roles: 500, options: 1000, patchOps: 5000, testsPerFormula: 100,
  opsPerPlan: 10000, recordsPerOp: 5000, waveSize: 100, concurrency: 8, pageSize: 500, writeBatch: 100,
}

let current: ResourceLimits = { ...DEFAULTS }

export const limits = (): Readonly<ResourceLimits> => current

/** Change limits for this process (tests, a deployment's own bounds). Values must be whole numbers of at least 1. */
export function configureLimits(over: Partial<ResourceLimits>): Readonly<ResourceLimits> {
  const next = { ...current }
  for (const [k, v] of Object.entries(over) as [keyof ResourceLimits, number][]) {
    if (!(k in DEFAULTS)) throw new Error(`unknown limit ${k}`)
    if (!Number.isInteger(v) || v < 1) throw new Error(`limit ${k} must be a whole number of at least 1`)
    next[k] = v
  }
  current = next
  return current
}

export const resetLimits = () => { current = { ...DEFAULTS } }

/** read GENIUS_LIMIT_<NAME> (for example GENIUS_LIMIT_WAVESIZE) from an environment object */
export function limitsFromEnv(env: Record<string, string | undefined>): Partial<ResourceLimits> {
  const out: Partial<ResourceLimits> = {}
  for (const k of Object.keys(DEFAULTS) as (keyof ResourceLimits)[]) {
    const raw = env[`GENIUS_LIMIT_${k.toUpperCase()}`]
    if (raw !== undefined && raw !== '' && Number.isInteger(Number(raw)) && Number(raw) >= 1) out[k] = Number(raw)
  }
  return out
}

/** What one model response is asked to design. Larger systems are built in batches: the foundation first, then the rest. */
export const GENERATION_BUDGET = { modules: 40, fieldsPerModule: 80, relationships: 80, workflows: 60, dashboards: 10, patchOps: 80 } as const
