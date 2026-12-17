import { describe, expect, it } from 'vitest'
import { claimsCompletion, looksLikeBuildBrief, NO_CHANGE_NOTE, withNoChangeNote } from '#/genius/intelligence/claims'
import { classifyTurn } from '#/genius/intelligence/conversationGate'
import { isDiscussion } from '#/genius/service/run'

const BRIEF = `Mujhe ek academy ke liye CRM chahiye. Is mein Students module ho jis mein name, phone, class aur fee status fields hon. Teachers module ho aur Attendance module ho jo students se linked ho. Ek Fees pipeline ho (pending, partial, paid stages), ek dashboard ho jis mein total students, paid fees aur attendance chart ho. Parents ke liye form ho, aur overdue fees ki automation ho jo reminder bheje. Roles bhi set karo: admin, teacher, accountant.`
const BRIEF_EN = `I want a CRM for my tutoring business. Create a Students module with name, email, phone, grade and status fields. Create a Sessions module linked to Students with date, tutor and notes. Add a pipeline for enquiries (new, trial, enrolled), a dashboard showing active students and sessions this week, an intake form, and an automation that emails a reminder the day before each session.`

describe('a long CRM brief is a build request, not a chat', () => {
  it('is recognised in Roman Urdu and English, and not for questions, negations or short messages', () => {
    expect(looksLikeBuildBrief(BRIEF)).toBe(true)
    expect(looksLikeBuildBrief(BRIEF_EN)).toBe(true)
    expect(looksLikeBuildBrief('How would a CRM with modules, fields, dashboards and pipelines work for a school? I want to understand it before building anything. '.repeat(3) + '?')).toBe(false)
    expect(looksLikeBuildBrief('Do not create any modules, fields or dashboards, only explain pipelines. '.repeat(5))).toBe(false)
    expect(looksLikeBuildBrief('add a Parent Phone field to Students')).toBe(false)
  })
  it('routes to the write path and is not treated as a discussion', () => {
    for (const b of [BRIEF, BRIEF_EN]) {
      expect(classifyTurn(b)).toMatchObject({ route: 'write', mutating: true, kind: 'build' })
      expect(isDiscussion(b)).toBe(false)
    }
  })
  it('Discuss Only still only explains it', () => {
    expect(classifyTurn(BRIEF_EN, { discussOnly: true })).toMatchObject({ route: 'conversation', mutating: false, suppressed: true })
  })
})

describe('a text answer never leaves the impression that something was built', () => {
  it('detects completion claims in English, Roman Urdu and Urdu', () => {
    for (const t of ['Done! Everything is built and ready.', 'I have created the Students and Fees modules.', 'Sab kuch ban gaya, check kar lo', 'Maine modules bana diye hain', 'سب بن گیا ہے', 'All set, your CRM is ready.']) expect(claimsCompletion(t), t).toBe(true)
    for (const t of ['A pipeline has stages such as new and won.', 'Which module do you mean?', 'You have 3 modules.']) expect(claimsCompletion(t), t).toBe(false)
  })
  it('adds the note when nothing changed, once, and not when a change was made', () => {
    const t = 'Great, everything is built and ready!'
    expect(withNoChangeNote(t, false)).toBe(`${t}\n\n${NO_CHANGE_NOTE}`)
    expect(withNoChangeNote(withNoChangeNote(t, false), false).split(NO_CHANGE_NOTE)).toHaveLength(2)
    expect(withNoChangeNote(t, true)).toBe(t)
    expect(withNoChangeNote('A pipeline has stages.', false)).toBe('A pipeline has stages.')
  })
})
