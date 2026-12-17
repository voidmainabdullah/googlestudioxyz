import { LogoIcon } from './Logo'

/**
 * The one full-screen loading state: ONLY the Zedue mark with a slow, gentle pulse. No text, no skeletons.
 * Used for first load, the auth callback, route-blocking transitions, Studio init and workspace init.
 * Background work uses small inline spinners instead. Motion is disabled for people who prefer reduced motion (see styles.css).
 */
export function LoadingScreen({ overlay = false }: { overlay?: boolean }) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading"
      className={overlay ? 'fixed inset-0 z-[90] flex items-center justify-center bg-app' : 'flex min-h-screen w-full items-center justify-center bg-app'}
    >
      <span className="logo-load">
        <LogoIcon size={56} />
      </span>
    </div>
  )
}
