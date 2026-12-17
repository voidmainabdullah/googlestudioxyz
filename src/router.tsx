import { createRouter as createTanStackRouter } from '@tanstack/react-router'
import { LoadingScreen } from '#/components/brand/LoadingScreen'
import { RouteError } from '#/components/layout/RouteError'
import { routeTree } from './routeTree.gen'

export function getRouter() {
  const router = createTanStackRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
    // a route that blocks for more than a moment shows the one global loading screen (the logo alone)
    defaultPendingComponent: () => <LoadingScreen overlay />,
    defaultPendingMs: 350,
    defaultPendingMinMs: 300,
    defaultErrorComponent: RouteError,
  })

  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
