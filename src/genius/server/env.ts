/**
 * Server environment. Secrets (GEMINI_API_KEY) are Worker bindings; with `nodejs_compat` they surface on process.env.
 * Only server code imports this file; the key is never returned to, or bundled for, the browser.
 */
export type ServerEnv = Record<string, string | undefined>

/** The Worker bindings only, without owner-managed overrides. */
export function readBaseServerEnv(): ServerEnv {
  const p = (globalThis as { process?: { env?: ServerEnv } }).process
  return p?.env ? { ...p.env } : {}
}

let overlay: (() => ServerEnv | undefined) | undefined

/** Runtime configuration hook (src/server/config/runtime.ts): owner-managed values layered over the bindings, per key. */
export function setServerEnvOverlay(fn: (() => ServerEnv | undefined) | undefined): void {
  overlay = fn
}

export function readServerEnv(): ServerEnv {
  const base = readBaseServerEnv()
  const extra = overlay?.()
  return extra ? { ...base, ...extra } : base
}
