import { ApiError, respond } from '#/server/http'

/** respond() with the CRM error shape: every failure carries `details` (field errors, the current version on a conflict…). */
export const crmRespond = (fn: () => Promise<unknown>) =>
  respond(async () => {
    try {
      return await fn()
    } catch (e) {
      if (e instanceof ApiError && !('details' in e.extra)) e.extra = { ...e.extra, details: {} }
      throw e
    }
  })
