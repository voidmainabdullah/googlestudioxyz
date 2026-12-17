import { createFileRoute } from '@tanstack/react-router'
import { requireUser } from '#/server/context'
import { respond } from '#/server/http'
import { handleOwner } from '#/server/ownerApi'

/**
 * /api/owner/<resource>: every request is authenticated and role-checked on the server before anything else happens (handleOwner
 * calls requireOwner before it even looks at the resource name, so non-owners get 403 for every path, existing or not).
 * Responses are `no-store` (see http.json).
 */
const run = (method: string) => ({ request, params }: { request: Request; params: { _splat?: string } }) =>
  respond(async () => {
    const ctx = await requireUser(request)
    return handleOwner(ctx, method, (params._splat ?? '').replace(/^\/+|\/+$/g, ''), request)
  })

export const Route = createFileRoute('/api/owner/$')({
  server: { handlers: { GET: run('GET'), POST: run('POST'), PUT: run('PUT'), DELETE: run('DELETE') } },
})
