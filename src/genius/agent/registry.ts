import { z } from 'zod'
import type { Intent } from '../ai/intent-parser'

/**
 * The Semantic Tool Registry: what Genius can DO, described by what each ability is FOR, never by trigger words.
 * The model reads these descriptions and picks the ability whose purpose matches what the person means, in any language and at any
 * length. Nothing here matches on nouns or verbs. What is available at a given moment is decided by the STATE of the app (is there a
 * CRM yet, are there automations, may this person change the configuration, is Discuss Only on), so an ability that cannot work is
 * never offered: "simulate a workflow" does not exist while there are no workflows.
 */
export interface AppState {
  hasModules: boolean
  moduleCount: number
  workflowCount: number
  hasVersions: boolean
  /** may change configuration (fields, modules, workflows, dashboards) */
  canChange: boolean
  discussOnly: boolean
}

export type CapabilityName =
  | 'chat_reply' | 'answer_question' | 'build_crm' | 'modify_crm' | 'configure_calculation' | 'change_records'
  | 'explain_calculation' | 'simulate_workflow' | 'delete_or_deactivate' | 'restore_version' | 'repair_design' | 'ask_clarification'

export interface Capability {
  name: CapabilityName
  /** what this ability is for, in the terms of the person's goal */
  purpose: string
  /** situations in which it is the right choice (meaning, not keywords) */
  whenToUse: string[]
  /** situations that look similar but belong to another ability */
  notFor?: string[]
  /** short, varied examples in different languages and styles: they teach the model the use-case, they are never matched */
  examples: string[]
  /** changes configuration or data (needs approval downstream) */
  mutating: boolean
  /** the Studio intent this ability runs as */
  intent: Intent | 'conversation'
  /** extra arguments the model may supply */
  args: z.ZodType
  /** is this ability possible right now? */
  available: (s: AppState) => boolean
}

const none = z.object({}).strict()
const changing = (s: AppState) => s.canChange && !s.discussOnly

export const CAPABILITIES: readonly Capability[] = [
  {
    name: 'chat_reply', intent: 'conversation', mutating: false, args: z.object({ reply: z.string().max(1200) }).strict(), available: () => true,
    purpose: 'Talk with the person: greetings, thinking aloud, sharing an idea or a worry, small talk, thanks. Nothing is read or changed.',
    whenToUse: ['the person is chatting, venting, brainstorming or has not asked for anything yet', 'a short reaction to what was just said that needs no action'],
    notFor: ['any request to build, change, show, count or explain something in the CRM'],
    examples: ['hi', 'baat sun', 'I have a problem', 'mujhe ek idea aaya hai', 'thanks, that helps'],
  },
  {
    name: 'answer_question', intent: 'question', mutating: false, args: none, available: () => true,
    purpose: 'Answer a question about the workspace (what exists, counts, totals, records) or a general CRM question. Read only.',
    whenToUse: ['the person wants information, a number, a list, a summary or advice', 'a "what if" or "how should I" that is discussion, not an instruction'],
    notFor: ['asking for something to be created or changed', 'asking how one specific calculation is worked out (explain_calculation)'],
    examples: ['how many deals did we win this month', 'show me overdue tasks', 'kitne leads hain', 'what would a good pipeline look like for agencies'],
  },
  {
    name: 'build_crm', intent: 'new_build', mutating: true, args: none, available: changing,
    purpose: 'Design and create a whole new system from a description of a business or a specification: modules, fields, relationships, pipelines, calculations, data flows, automations and dashboards. The description can be a single line or many pages.',
    whenToUse: ['the person wants a complete CRM or system for some business, whether the workspace is empty or not', 'a long specification that lists what the system must contain. Its sections about testing, history, rollback, security or automation describe parts OF the system to build, they are not separate requests'],
    notFor: ['adding one thing to a CRM that already exists (modify_crm)', 'a question about how to build a CRM (answer_question)'],
    examples: ['Build me a CRM for my software agency', 'mujhe sales pipeline chahiye white-label company ke liye', '# Build a complete Sales & Campaign CRM ... (a long spec)'],
  },
  {
    name: 'modify_crm', intent: 'modify', mutating: true, args: none, available: (s) => changing(s) && s.hasModules,
    purpose: 'Change or extend what already exists: add or rename a field, module, form, view, pipeline stage, relationship, dashboard widget, role or automation.',
    whenToUse: ['the person points at part of the existing CRM and wants it different or wants something added to it'],
    notFor: ['creating records of data (change_records)', 'a brand new system (build_crm)'],
    examples: ['add a phone number to contacts', 'Deals me ek stage add karo', 'make the budget field required', 'add a dashboard of revenue by campaign'],
  },
  {
    name: 'configure_calculation', intent: 'configure', mutating: true, args: none, available: (s) => changing(s) && s.hasModules,
    purpose: 'Create one calculation, one conditional rule or one dashboard from plain words, on modules that exist. Always a draft until confirmed.',
    whenToUse: ['the person describes a value to compute from other fields, an if-this-then-that rule, or a chart over existing data'],
    notFor: ['explaining an existing calculation (explain_calculation)'],
    examples: ['remaining = total minus paid', 'if the amount is over 5000 mark it high priority', 'show revenue by month'],
  },
  {
    name: 'change_records', intent: 'modify', mutating: true, args: none, available: (s) => s.canChange && !s.discussOnly && s.hasModules,
    purpose: 'Add, update or delete records (the data itself: a person, a deal, a task), or send an email, in modules that exist.',
    whenToUse: ['the person gives data to store or asks for specific rows to change or remove'],
    notFor: ['changing the structure of a module (modify_crm)'],
    examples: ['add employee Abdullah', 'Acme ka status won kar do', 'delete the test deals'],
  },
  {
    name: 'explain_calculation', intent: 'explain_calculation', mutating: false, args: none, available: (s) => s.hasModules,
    purpose: 'Explain how a specific number, formula or dashboard widget is calculated, from the stored definition. Read only.',
    whenToUse: ['the person asks why a figure is what it is or how it is worked out'],
    examples: ['how is weighted revenue calculated', 'ye total kaise nikala gaya'],
  },
  {
    name: 'simulate_workflow', intent: 'simulate_workflow', mutating: false, args: none, available: (s) => s.workflowCount > 0,
    purpose: 'Dry-run one EXISTING automation on current records to show what it would do. Nothing runs and nothing is sent. Only possible when automations exist.',
    whenToUse: ['the person asks what an automation that already exists would do, or to test it safely'],
    notFor: ['a long specification that merely mentions testing the automations it asks you to create (build_crm)'],
    examples: ['what would the stale deal reminder do today', 'dry run the follow-up automation'],
  },
  {
    name: 'delete_or_deactivate', intent: 'delete_or_deactivate', mutating: true, args: none, available: (s) => changing(s) && s.hasModules,
    purpose: 'Remove or switch off part of the CRM (a field, module, automation, view, stage). A dependency report is shown before anything is applied.',
    whenToUse: ['the person clearly wants an existing component gone or turned off'],
    examples: ['delete the notes field', 'band kar do wo automation'],
  },
  {
    name: 'restore_version', intent: 'restore_version', mutating: true, args: none, available: (s) => changing(s) && s.hasVersions,
    purpose: 'Undo the last configuration change or go back to an earlier version. Only possible when changes have been applied.',
    whenToUse: ['the person wants a previous state of the CRM configuration back'],
    notFor: ['a specification that lists "rollback" or "history" as a feature of a system to build (build_crm)'],
    examples: ['undo that', 'go back to version 3', 'pehle jaisa kar do'],
  },
  {
    name: 'repair_design', intent: 'repair', mutating: true, args: none, available: (s) => changing(s) && s.hasModules,
    purpose: 'Fix something in the existing CRM that is broken or gives a wrong result.',
    whenToUse: ['the person reports a malfunction and wants it fixed'],
    examples: ['the total is wrong, fix it', 'this form does not save'],
  },
  {
    name: 'ask_clarification', intent: 'question', mutating: false, args: z.object({ question: z.string().max(300) }).strict(), available: () => true,
    purpose: 'Ask ONE short question when the request cannot be acted on safely without a missing fact. Not for details that have a sensible default.',
    whenToUse: ['two very different things are possible and choosing wrong would change the CRM in a way that is hard to undo'],
    examples: ['(the person says "delete it" with nothing to point at)'],
  },
]

export const capabilityByName = (n: string): Capability | undefined => CAPABILITIES.find((c) => c.name === n)
export const availableCapabilities = (s: AppState): Capability[] => CAPABILITIES.filter((c) => c.available(s))
