import type { DateOverride, WeeklyRule } from './slots'
import type { Recurrence } from './recurrence'

export type LocationKind = 'none' | 'zoom' | 'google_meet' | 'phone' | 'in_person' | 'custom'
export type VideoProvider = 'zoom' | 'google_meet'

export interface BookingProfile {
  slug: string
  displayName: string
  timezone: string
  weekly: WeeklyRule[]
  overrides: DateOverride[]
  minNoticeMinutes: number
  maxWindowDays: number
  bufferBefore: number
  bufferAfter: number
  slotInterval: number | null
  dailyLimit: number | null
  enabled: boolean
}

export interface MeetingType {
  id: string
  slug: string
  title: string
  description: string
  durationMinutes: number
  /** extra lengths the invitee may choose instead of the default */
  durationOptions: number[]
  bufferBefore: number | null
  bufferAfter: number | null
  location: LocationKind
  locationDetail: string
  color: string
  reminderMinutes: number[]
  active: boolean
  position: number
}

export type BookingStatus = 'confirmed' | 'cancelled'

export interface Booking {
  id: string
  meetingTypeId: string | null
  title: string
  start: string
  end: string
  status: BookingStatus
  inviteeName: string
  inviteeEmail: string
  inviteeTimezone: string
  inviteePhone: string
  company: string
  notes: string
  location: LocationKind
  locationDetail: string
  joinUrl: string
  providerMeetingId: string
  passcode: string
  emailStatus: string
  rescheduledFrom: string | null
  cancelledAt: string | null
  cancelReason: string
  crmSyncedAt: string | null
  crmRecordId: string | null
  createdAt: string
}

export interface ProviderStatus {
  /** server has the app credentials (client id / secret) */
  configured: boolean
  /** this user has authorised the app */
  connected: boolean
  accountEmail: string
  missing: string[]
}

export interface IntegrationStatus {
  zoom: ProviderStatus
  google: ProviderStatus
  email: { configured: boolean; provider: string; missing: string[] }
  cron: { configured: boolean; missing: string[] }
}

export interface Participant { email: string; name?: string }

export interface VideoMeeting {
  id: string
  provider: VideoProvider
  status: 'scheduled' | 'cancelled'
  title: string
  description: string
  start: string
  durationMinutes: number
  timezone: string
  recurrence: Recurrence | null
  participants: Participant[]
  joinUrl: string
  providerMeetingId: string
  passcode: string
  calendarEventId: string
  bookingId: string | null
  crmLink: { moduleId?: string; recordId?: string; label?: string }
  invitationStatus: string
  createdAt: string
  updatedAt: string
}

export interface VideoMeetingHistory { id: number; meetingId: string; action: string; detail: Record<string, unknown>; createdAt: string }

/** What the public booking page needs about the host. */
export interface PublicBookingPage {
  slug: string
  displayName: string
  timezone: string
  maxWindowDays: number
  types: Pick<MeetingType, 'id' | 'slug' | 'title' | 'description' | 'durationMinutes' | 'durationOptions' | 'location' | 'color'>[]
}

export const LOCATION_LABEL: Record<LocationKind, string> = {
  none: 'No location',
  zoom: 'Zoom',
  google_meet: 'Google Meet',
  phone: 'Phone call',
  in_person: 'In person',
  custom: 'Custom link',
}
