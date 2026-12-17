import type { Question } from '../blueprint/schema'
import type { ProjectDestination, QuestionAnswer } from '../state/types'

/**
 * Where a NEW project goes. Every new build asks this first ("Where would you like to save this project?") and nothing is
 * designed, previewed or saved until the person has answered. The answer is never stored in the project memory: it belongs to
 * this one build, so the next new project asks again.
 */
export const DESTINATION_QUESTION_ID = 'destination'
export const DESTINATION_QUESTION = 'Where would you like to save this project?'
export const DESTINATION_CURRENT = 'Save in the current workspace'
export const DESTINATION_NEW = 'Create a new workspace'

export function destinationQuestion(): Question {
  return {
    id: DESTINATION_QUESTION_ID,
    question: DESTINATION_QUESTION,
    why: 'Nothing is created until you publish, and it goes where you say.',
    options: [DESTINATION_CURRENT, DESTINATION_NEW],
    // Skip means "do not touch my current workspace": the project gets its own
    safeDefault: DESTINATION_NEW,
  }
}

export const isDestinationQuestion = (q: Pick<Question, 'id'>): boolean => q.id === DESTINATION_QUESTION_ID

/** Read the person's answer. A typed answer ("Write your own") is taken as the name of the new workspace. */
export function parseDestination(answer: string): ProjectDestination {
  const a = answer.trim()
  if (a === DESTINATION_CURRENT) return { mode: 'current' }
  if (a === DESTINATION_NEW || !a) return { mode: 'new' }
  if (/^(save\s+)?(in\s+)?(the\s+|this\s+)?(current|this|existing)\s+(workspace|project)\.?$/i.test(a) || /^(current|here|this one)\.?$/i.test(a)) return { mode: 'current' }
  if (/^(create\s+)?(a\s+)?new(\s+workspace)?\.?$/i.test(a)) return { mode: 'new' }
  return { mode: 'new', workspaceName: a.slice(0, 60) }
}

export const destinationFromAnswers = (answers: QuestionAnswer[]): ProjectDestination | undefined => {
  const a = [...answers].reverse().find((x) => x.questionId === DESTINATION_QUESTION_ID)
  return a ? parseDestination(a.answer) : undefined
}

/** The answers that belong to the design itself (everything except where it is saved). */
export const withoutDestination = (answers: QuestionAnswer[]): QuestionAnswer[] => answers.filter((a) => a.questionId !== DESTINATION_QUESTION_ID)
