/** Deterministic CRM metrics. Currency is never assumed: callers pass the workspace currency (or null). */
export interface Fee { id: string; studentId: string; amount: number; status: 'Paid' | 'Pending' | 'Overdue'; dueDate?: string }
export interface Attendance { id: string; studentId: string; date: string; status: 'Present' | 'Absent' | 'Late' }
export interface Expense { id: string; amount: number }

const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100
const uniqueById = <T extends { id: string }>(xs: T[]) => [...new Map(xs.map((x) => [x.id, x])).values()]

/**
 * Definitions: Collected = sum of Paid fees. Outstanding = Pending + Overdue (no partial payments exist in the model).
 * Overdue = Overdue fees only. Net profit = Collected - Expenses. Attendance rate = (Present + Late) / recorded sessions;
 * Late counts as attended. Records are de-duplicated by id so joins cannot double count.
 */
export function academyMetrics(input: { students: { id: string }[]; fees: Fee[]; attendance: Attendance[]; expenses: Expense[]; currency: string | null }) {
  const fees = uniqueById(input.fees), att = uniqueById(input.attendance), exp = uniqueById(input.expenses)
  const collected = sum(fees.filter((f) => f.status === 'Paid').map((f) => f.amount))
  const outstanding = sum(fees.filter((f) => f.status !== 'Paid').map((f) => f.amount))
  const overdue = sum(fees.filter((f) => f.status === 'Overdue').map((f) => f.amount))
  const expenses = sum(exp.map((e) => e.amount))
  const attended = att.filter((a) => a.status === 'Present' || a.status === 'Late').length
  return {
    totalStudents: uniqueById(input.students).length,
    collectedFees: collected,
    outstandingFees: outstanding,
    overdueFees: overdue,
    totalExpenses: expenses,
    estimatedNetProfit: Math.round((collected - expenses) * 100) / 100,
    attendanceRate: att.length ? Math.round((attended / att.length) * 10000) / 100 : null,
    currency: input.currency,
  }
}
