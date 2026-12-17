import { createFileRoute } from '@tanstack/react-router'
import { requireUser } from '#/server/context'
import { ApiError, respond } from '#/server/http'
import { requireFeature } from '#/server/features'
import { deleteFile, getStorage, listFiles, signedUrl, uploadFile } from '#/server/storage'

/**
 * Cloud files. GET lists (or, with ?id=, returns a short-lived signed URL for the owner); POST uploads (multipart, field "file");
 * DELETE ?id= removes. The quota is checked atomically in the database before any byte is stored.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const Route = createFileRoute('/api/files')({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          const id = new URL(request.url).searchParams.get('id')
          if (id) {
            if (!UUID.test(id)) throw new ApiError(400, 'bad_request', 'Invalid file id.')
            return { ok: true, ...(await signedUrl(ctx, id)) }
          }
          const [files, storage] = await Promise.all([listFiles(ctx), getStorage(ctx)])
          return { ok: true, files, storage }
        }),
      POST: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          await requireFeature(ctx, ctx.userId, 'cloud_storage')
          let form: FormData
          try {
            form = await request.formData()
          } catch {
            throw new ApiError(400, 'bad_request', 'Send the file as multipart form data in the "file" field.')
          }
          const file = form.get('file')
          if (!(file instanceof File)) throw new ApiError(400, 'bad_request', 'No file was sent.')
          const saved = await uploadFile(ctx, file)
          return { ok: true, file: saved, storage: await getStorage(ctx) }
        }),
      DELETE: ({ request }: { request: Request }) =>
        respond(async () => {
          const ctx = await requireUser(request)
          const id = new URL(request.url).searchParams.get('id') ?? ''
          if (!UUID.test(id)) throw new ApiError(400, 'bad_request', 'Invalid file id.')
          await deleteFile(ctx, id)
          return { ok: true, storage: await getStorage(ctx) }
        }),
    },
  },
})
