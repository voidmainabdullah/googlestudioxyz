import { createFileRoute } from '@tanstack/react-router'
import { requireCrmUser } from '#/server/crm/context'
import { crmRespond } from '#/server/crm/http'
import { CrmBody, handleCrm } from '#/server/crm/service'
import { readJson } from '#/server/http'

/**
 * CRM data API: workspaces, members, modules, records, views, dashboards and the rest, stored in Postgres. POST one operation
 * (see CrmBody); the caller is the verified signed-in user and every operation runs as them in the database.
 */
export const Route = createFileRoute('/api/crm')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        crmRespond(async () => {
          const ctx = await requireCrmUser(request)
          const body = await readJson(request, (v) => CrmBody.parse(v))
          return handleCrm(ctx.repo, body)
        }),
    },
  },
})
