import { beforeEach, describe, expect, it, vi } from 'vitest'
const run = vi.hoisted(() => ({ runGenius: vi.fn() }))
vi.mock('#/genius/service/run', async (orig) => ({ ...(await orig<typeof import('#/genius/service/run')>()), runGenius: run.runGenius }))
const api = vi.hoisted(() => vi.fn())
vi.mock('#/lib/api', async (orig) => ({ ...(await orig<typeof import('#/lib/api')>()), api }))
import { sendToStudio, useStudioStore } from '#/stores/studioStore'

/**
 * A description of a CRM that happens to mention email, a slash or a person to add used to be taken by one of the small shortcuts
 * (send an email, add a record, data for /Module) before the builder was asked: no design, no preview, nothing saved.
 */
const WS = 'ws_brief'
const BRIEFS: Record<string, string> = {
  'roman urdu, automation + email': 'Mujhe ek academy ke liye CRM chahiye. Is mein Students module ho jis mein name, phone, class aur fee status fields hon. Teachers module ho aur Attendance module ho jo students se linked ho. Ek Fees pipeline ho, ek dashboard ho, parents ke liye form ho, aur overdue fees ki automation ho jo email bheje. Roles bhi set karo.',
  'english, automation + email': 'I want a CRM for my tutoring business. Create a Students module with name, email, phone, grade and status fields. Create a Sessions module linked to Students with date, tutor and notes. Add a pipeline for enquiries (new, trial, enrolled), a dashboard showing active students and sessions this week, an intake form, and an automation that emails a reminder the day before each session.',
  'a slash in the text': 'Build a CRM for a clinic with Patients, Doctors and Appointments modules. Patients have name, phone and age/gender fields. Add a pipeline for visits (booked, seen, billed), a dashboard with revenue and a sign up form for new patients, and a reminder automation.',
  'a short one that mentions send email': 'Create a CRM with Leads, Deals and Companies modules and a workflow to send email to new leads.',
}
beforeEach(() => { run.runGenius.mockReset(); run.runGenius.mockResolvedValue({ kind: 'failed', message: 'stop', retryable: false }); api.mockReset(); useStudioStore.getState().reset?.(WS) })

describe('a CRM brief always reaches the builder', () => {
  for (const [name, text] of Object.entries(BRIEFS)) it(name, async () => {
    await sendToStudio(WS, text)
    expect(run.runGenius).toHaveBeenCalledTimes(1)
    expect(api).not.toHaveBeenCalled()
  })
  it('a real one-off email instruction still takes the email shortcut', async () => {
    api.mockRejectedValue(new Error('x'))
    await sendToStudio(WS, 'send email to someone@example.com that the meeting moved to Friday')
    expect(run.runGenius).not.toHaveBeenCalled()
  })
})
