import { createFileRoute } from '@tanstack/react-router'
import { requireCrmUser } from '#/server/crm/context'
import { crmRespond } from '#/server/crm/http'
import { handleMigrate, MigrateBody } from '#/server/crm/service'
import { readJson } from '#/server/http'

/** Moves the signed-in user's browser data into the database in checksummed, resumable batches (see supabase/migrations/0550). */
export const Route = createFileRoute('/api/crm-migrate')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        crmRespond(async () => {
          const ctx = await requireCrmUser(request)
          const body = await readJson(request, (v) => MigrateBody.parse(v))
          return handleMigrate(ctx.repo, body)
        }),
    },
  },
})
