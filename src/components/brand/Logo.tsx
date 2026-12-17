import { cn } from '#/utils/id'

export const BRAND_NAME = 'Zedue'
export const BRAND_DOMAIN = 'Zedue.com'
export const ASSISTANT_NAME = 'Genius'

/** Wordmark artwork: white on transparent for dark surfaces, dark for light surfaces. */
export const LOGO_ON_DARK = '/zedue-logo-light.png'
export const LOGO_ON_LIGHT = '/zedue-logo-dark.png'

/**
 * The Zedue mark on a dark rounded tile, so it stays legible on light and dark surfaces. Pass `bare` on a surface that is
 * already dark to draw the mark without its tile.
 */
export function LogoIcon({ size = 32, className, title, bare = false }: { size?: number; className?: string; title?: string; bare?: boolean }) {
  const art = bare ? '/brand/zedue-mark.png' : size > 40 ? '/brand/zedue-icon-512.png' : '/brand/zedue-icon-64.png'
  return (
    <span className={cn('inline-grid shrink-0 place-items-center overflow-hidden', className)} style={{ width: size, height: size }} role={title ? 'img' : undefined} aria-label={title}>
      <img src={art} alt="" aria-hidden width={size} height={size} draggable={false} className={cn('block size-full object-contain', bare && 'p-[12%]')} />
    </span>
  )
}

/** The full Zedue wordmark; the artwork follows the active theme (dark logo on the light theme, white logo on the dark theme). */
export function Wordmark({ height = 32, className }: { height?: number; className?: string }) {
  const style = { height, width: 'auto' } as const
  return (
    <span className={cn('inline-flex items-center', className)} role="img" aria-label={BRAND_NAME}>
      <img src={LOGO_ON_LIGHT} alt="" aria-hidden height={height} style={style} draggable={false} className="block dark:hidden" />
      <img src={LOGO_ON_DARK} alt="" aria-hidden height={height} style={style} draggable={false} className="hidden dark:block" />
    </span>
  )
}

/** The white wordmark, for surfaces that are always dark whatever the theme. */
export function LogoFull({ height = 32, className }: { height?: number; className?: string }) {
  return <img src={LOGO_ON_DARK} alt={BRAND_NAME} height={height} style={{ height, width: 'auto' }} draggable={false} className={cn('block', className)} />
}
