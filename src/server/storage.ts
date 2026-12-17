import type { Ctx } from './context'
import { ApiError } from './http'
import { requireFeature } from './features'
import { formatBytes } from '#/lib/storageQuota'

/** Cloud file storage: every upload goes through here so the quota is checked atomically in the database (reserve_upload). */
export const BUCKET = 'user-files'

export interface StorageInfo {
  used_bytes: number
  limit_bytes: number
  remaining_bytes: number
}

export async function getStorage(ctx: Pick<Ctx, 'admin' | 'userId'>): Promise<StorageInfo> {
  const { data, error } = await ctx.admin.rpc('get_storage', { p_user: ctx.userId })
  if (error) throw new ApiError(500, 'db_error', 'Could not read your storage usage.')
  return data as StorageInfo
}

export interface FileRow {
  id: string
  file_name: string
  mime_type: string | null
  size_bytes: number
  created_at: string
}

export async function listFiles(ctx: Pick<Ctx, 'admin' | 'userId'>): Promise<FileRow[]> {
  const { data, error } = await ctx.admin.from('user_files').select('id, file_name, mime_type, size_bytes, created_at').eq('owner_id', ctx.userId).eq('status', 'ready').order('created_at', { ascending: false }).limit(500)
  if (error) throw new ApiError(500, 'db_error', 'Could not list your files.')
  return (data ?? []) as FileRow[]
}

export async function uploadFile(ctx: Ctx, file: File): Promise<FileRow> {
  const { entitlements } = await requireFeature(ctx, ctx.userId, 'cloud_storage')
  const maxFile = entitlements.limits.max_file_bytes ?? null
  const fileLimit = entitlements.limits.files ?? null
  if (fileLimit !== null) {
    const { count } = await ctx.admin.from('user_files').select('id', { count: 'exact', head: true }).eq('owner_id', ctx.userId).eq('status', 'ready')
    if ((count ?? 0) >= fileLimit) throw new ApiError(403, 'limit_reached', `Your ${entitlements.plan.display_name} plan allows up to ${fileLimit} files. Delete some or upgrade.`)
  }
  const fileId = crypto.randomUUID()
  const { data, error } = await ctx.admin.rpc('reserve_upload', { p_user: ctx.userId, p_file_id: fileId, p_file_name: file.name || 'file', p_mime: file.type || null, p_size: file.size, p_max_file_bytes: maxFile })
  if (error) throw new ApiError(500, 'db_error', 'Could not start the upload.')
  const r = data as { ok: boolean; code?: string; object_path?: string; remaining_bytes?: number; limit_bytes?: number; max_file_bytes?: number }
  if (!r.ok) {
    if (r.code === 'quota_exceeded') throw new ApiError(413, 'quota_exceeded', `Not enough storage: this file is ${formatBytes(file.size)} and you have ${formatBytes(r.remaining_bytes ?? 0)} left of ${formatBytes(r.limit_bytes ?? 0)}. Delete files or upgrade your plan.`, { remaining_bytes: r.remaining_bytes, limit_bytes: r.limit_bytes })
    if (r.code === 'file_too_large') throw new ApiError(413, 'file_too_large', `This file is ${formatBytes(file.size)}; your plan allows files up to ${formatBytes(r.max_file_bytes ?? 0)}.`)
    throw new ApiError(500, 'db_error', 'Could not start the upload.')
  }
  const up = await ctx.admin.storage.from(BUCKET).upload(r.object_path!, file, { contentType: file.type || 'application/octet-stream', upsert: false })
  if (up.error) {
    await ctx.admin.rpc('abort_upload', { p_user: ctx.userId, p_file_id: fileId })
    console.error('[storage] upload failed:', up.error.message)
    throw new ApiError(502, 'upload_failed', 'The upload failed and nothing was stored. Please try again.')
  }
  const fin = await ctx.admin.rpc('finalize_upload', { p_user: ctx.userId, p_file_id: fileId })
  if (fin.error || !(fin.data as { ok: boolean }).ok) {
    await ctx.admin.storage.from(BUCKET).remove([r.object_path!])
    await ctx.admin.rpc('abort_upload', { p_user: ctx.userId, p_file_id: fileId })
    throw new ApiError(500, 'db_error', 'The upload could not be completed. Please try again.')
  }
  return { id: fileId, file_name: file.name, mime_type: file.type || null, size_bytes: file.size, created_at: new Date().toISOString() }
}

export async function deleteFile(ctx: Ctx, fileId: string): Promise<void> {
  const { data, error } = await ctx.admin.rpc('delete_user_file', { p_user: ctx.userId, p_file_id: fileId })
  if (error) throw new ApiError(500, 'db_error', 'Could not delete that file.')
  const r = data as { ok: boolean; bucket?: string; object_path?: string }
  if (!r.ok) throw new ApiError(404, 'not_found', 'That file does not exist.')
  const rm = await ctx.admin.storage.from(r.bucket ?? BUCKET).remove([r.object_path!])
  if (rm.error) console.error('[storage] object removal failed (registry already updated):', rm.error.message)
}

/** Signed URL, only for the owner of the file (ownership is checked against the registry with the verified user id). */
export async function signedUrl(ctx: Ctx, fileId: string): Promise<{ url: string; file_name: string }> {
  const { data, error } = await ctx.admin.from('user_files').select('object_path, bucket, file_name').eq('id', fileId).eq('owner_id', ctx.userId).eq('status', 'ready').maybeSingle()
  if (error) throw new ApiError(500, 'db_error', 'Could not read that file.')
  if (!data) throw new ApiError(404, 'not_found', 'That file does not exist.')
  const s = await ctx.admin.storage.from(data.bucket as string).createSignedUrl(data.object_path as string, 120, { download: data.file_name as string })
  if (s.error || !s.data) throw new ApiError(500, 'storage_error', 'Could not create a download link.')
  return { url: s.data.signedUrl, file_name: data.file_name as string }
}

