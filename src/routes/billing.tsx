import { createFileRoute, redirect } from '@tanstack/react-router'

// Plan & Billing lives in Workspace settings now. `checkout=return` is what the payment provider sends people back with: keep it.
export const Route = createFileRoute('/billing')({
  validateSearch: (s: Record<string, unknown>): { checkout?: string } => ({ checkout: typeof s.checkout === 'string' ? s.checkout : undefined }),
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/workspace-settings', search: { section: 'billing', ...(search.checkout ? { checkout: search.checkout } : {}) }, replace: true })
  },
})
