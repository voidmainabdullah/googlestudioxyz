import { useCallback, useEffect, useState } from 'react'
import { ApiFailure, api } from '#/lib/api'
import type { Booking, BookingProfile, IntegrationStatus, LocationKind, MeetingType, VideoMeeting, VideoMeetingHistory } from './types'
import type { Slot } from './slots'

/** Public (no auth) JSON POST: the booking page and the manage-booking link. */
export async function publicPost<T = any>(path: string, body: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' })
  } catch {
    throw new ApiFailure(0, 'network', 'Could not reach the server. Check your connection and try again.')
  }
  let data: Record<string, any> = {}
  try {
    data = await res.json()
  } catch {
    /* non-JSON body */
  }
  if (!res.ok || data.ok === false) throw new ApiFailure(res.status, String(data.code ?? 'error'), String(data.message ?? 'Something went wrong. Please try again.'), data)
  return data as T
}

export const missingOf = (e: unknown): string[] => (e instanceof ApiFailure && Array.isArray(e.data.missing) ? (e.data.missing as string[]) : [])

export interface PublicBookingView {
  title: string; start: string; end: string; status: 'confirmed' | 'cancelled'; inviteeName: string; inviteeEmail: string; inviteeTimezone: string
  location: LocationKind; locationDetail: string; joinUrl: string; passcode: string; hostName: string; emailStatus: string; cancelReason: string
}
export interface SlotsResponse { slots: Slot[]; timezone: string }
export interface BookResponse { booking: PublicBookingView; manageUrl: string; videoMissing?: boolean }
export interface ManageResponse { booking: PublicBookingView; slug: string | null; type: { slug: string; title: string; durationMinutes: number } | null; canChange: boolean }

export interface SchedulingOverview { profile: BookingProfile | null; types: MeetingType[]; bookings: Booking[]; status: IntegrationStatus; email: string }
export interface MeetingsOverview { meetings: VideoMeeting[]; history: VideoMeetingHistory[]; status: IntegrationStatus }

/** Loads a signed-in GET endpoint; a "setup required" answer is returned as `missing` instead of an error. */
export function useServerData<T>(path: string) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<ApiFailure | null>(null)
  const [loading, setLoading] = useState(true)
  const load = useCallback(async () => {
    setLoading(true)
    try {
      setData(await api<T>(path))
      setError(null)
    } catch (e) {
      setError(e instanceof ApiFailure ? e : new ApiFailure(0, 'error', e instanceof Error ? e.message : 'Something went wrong.'))
    } finally {
      setLoading(false)
    }
  }, [path])
  useEffect(() => {
    void load()
  }, [load])
  return { data, setData, error, loading, reload: load, missing: error?.setupRequired ? missingOf(error) : null }
}
