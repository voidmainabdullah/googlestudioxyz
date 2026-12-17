import { describe, expect, it } from 'vitest'
import { parseIntent } from '#/genius/ai/intent-parser'

const ctx = { hasModules: true, knownNames: ['Students', 'Fees'] }
const ACADEMY = `Create an Academy CRM with these modules. Students: Name, Email, Phone, Course, Admission Date, Status. Fees: Student relationship, Amount, Due Date, Payment Date, Fee Status (Paid, Pending, Overdue). Attendance: Student relationship, Date, Class, Attendance Status (Present, Absent, Late). Expenses: Category, Amount, Date, Description. Dashboard: Total Students, Collected Fees, Outstanding Fees, Overdue Fees, Total Expenses, Estimated Net Profit, Attendance Rate. Automations: new student welcome, fee payment confirmation when Fee Status changes to Paid, late fee notification when a fee becomes Overdue. Keep all automations disabled.`

describe('genius routing regressions', () => {
  it('academy CRM is a multi-part write, never read-only or workflow lookup', () => {
    const r = parseIntent(ACADEMY, { hasModules: false })
    console.log('academy', JSON.stringify(r))
    expect(r.readOnly).toBe(false)
    expect(r.intent).toBe('new_build')
    expect(r.multi).toBe(true)
  })
  it('English field creation is a modify', () => {
    const r = parseIntent('In my existing Students module, create a new field named Parent Phone with field type Phone.', ctx)
    console.log('en', JSON.stringify(r))
    expect(r.readOnly).toBe(false)
    expect(r.intent).toBe('modify')
  })
  it('Hinglish field creation is a modify', () => {
    const r = parseIntent("bro parent's or guardian phone field add kr students me", ctx)
    console.log('hi', JSON.stringify(r))
    expect(r.readOnly).toBe(false)
    expect(r.intent).toBe('modify')
  })
  it('read-only analysis stays read-only', () => {
    const r = parseIntent('Analyze my Students and Fees data. Tell me total students, total fees collected, outstanding fees and overdue fees. Do not modify anything.', ctx)
    console.log('ro', JSON.stringify(r))
    expect(r.readOnly).toBe(true)
  })
  it('disabled fee automation is a write', () => {
    const r = parseIntent("Whenever a student's fee becomes fully paid, prepare a confirmation email for that student. Keep the automation disabled until I approve it.", ctx)
    console.log('auto', JSON.stringify(r))
    expect(r.readOnly).toBe(false)
  })
})
