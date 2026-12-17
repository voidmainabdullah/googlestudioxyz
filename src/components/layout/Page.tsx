import type { ReactNode } from 'react'
import { usePageTitle } from '#/hooks/useData'
import { cn } from '#/utils/id'

/** Page wrapper: sets the document title. Content renders immediately (data is local or loaded by the page itself, so no fake loading delay). */
export function Page({ title, children, wide = false }: { title: string; skeleton?: 'cards' | 'table' | 'form'; children: ReactNode; wide?: boolean; loadKey?: string }) {
  usePageTitle(`${title} · Zedue`)
  return <div className={cn('mx-auto w-full', wide ? 'max-w-none' : 'max-w-7xl')}>{children}</div>
}
