import { createFileRoute } from '@tanstack/react-router'
import { requireCrmUser } from '#/server/crm/context'
import { crmRespond } from '#/server/crm/http'
import { GeniusDataBody } from '#/server/genius/assistant'
import { handleGeniusData } from '#/server/genius/http'
import { keepAliveJson, readJson } from '#/server/http'

/**
 * Genius on the workspace's CRM data: POST { op: 'tool' | 'plan' | 'ask', workspaceId, ... } (see GeniusDataBody). The caller is
 * the verified signed-in user and every query runs as them in the database; writes are reported only after a read-back.
 */
export const Route = createFileRoute('/api/genius-data')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        crmRespond(async () => {
          const ctx = await requireCrmUser(request)
          const body = await readJson(request, (v) => GeniusDataBody.parse(v))
          // a model turn can take a while: keep the connection busy so it is not dropped as idle
          return body.op === 'ask' ? keepAliveJson(() => handleGeniusData(ctx, body)) : handleGeniusData(ctx, body)
        }),
    },
  },
})
