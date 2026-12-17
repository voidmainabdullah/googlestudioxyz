import { createFileRoute } from '@tanstack/react-router'
import { requireCrmUser } from '#/server/crm/context'
import { crmRespond } from '#/server/crm/http'
import { DataFlowBody, handleDataFlow } from '#/server/dataflow/http'
import { readJson } from '#/server/http'

/**
 * Field-level data flows for the signed-in member: catalogue, validate, save (always disabled), activate / deactivate, versions,
 * restore, dry run, run logs, and field deletion with impact preview and undo. Every call runs as the member (their JWT).
 */
export const Route = createFileRoute('/api/dataflow')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        crmRespond(async () => {
          const ctx = await requireCrmUser(request)
          const body = await readJson(request, (v) => DataFlowBody.parse(v))
          return handleDataFlow(ctx.repo, body)
        }),
    },
  },
})
