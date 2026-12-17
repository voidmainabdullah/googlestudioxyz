import { createFileRoute } from '@tanstack/react-router'
import { handleUpload } from '#/server/attachments'
import { requireUser } from '#/server/context'
import { respond } from '#/server/http'

/**
 * Read a file for the AI assistants. POST multipart (field "file"): signed-in users with the Geni feature only, type and size
 * checked here, text and tables returned as JSON. Nothing is stored and nothing is charged: understanding the file happens in
 * a normal Geni task.
 */
export const Route = createFileRoute('/api/attachments')({
  server: {
    handlers: {
      POST: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          return { ok: true, extraction: await handleUpload(ctx, request) }
        }),
    },
  },
})
