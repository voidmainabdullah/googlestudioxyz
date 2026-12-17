import { FIELD_TYPES_AI, type ModuleDef } from '../../blueprint/schema'
import type { ActionType, PermissionKey, TriggerType } from '#/types'
import type { FieldTypeName, IndustryMatch } from './types'

/**
 * Industry knowledge library: reusable, reviewed knowledge packages the architect consults BEFORE it designs anything and
 * before any outside research. A package lists the modules (with fields, supported field types, validation rules and
 * pipelines), the parent links between them, the workflows and dashboards that usually matter, and least-privilege roles.
 *
 * Everything here is expressed in what the generator really supports: field types come from FIELD_TYPES_AI, triggers and
 * actions from the workflow registry. Packages are DATA the model is shown as guidance; they are never executed and never
 * applied without going through the normal blueprint validation. `templateIds` point at the ready-made templates in
 * src/templates that overlap the package (used for reuse and for tests).
 */
export type ModuleKind = ModuleDef['kind']

export interface LibField {
  name: string
  type: FieldTypeName
  required?: boolean
  unique?: boolean
  options?: string[]
  /** plain-language validation rule the field should carry */
  validation?: string
}

export interface LibModule {
  id: string
  name: string
  singular: string
  kind: ModuleKind
  /** part of the minimum useful system for this industry (the rest are optional recommendations) */
  core: boolean
  /** ids of modules this one belongs to: the relationship is declared child -> parent, many-to-one */
  parents: string[]
  fields: LibField[]
  /** stage labels when the module moves through a pipeline */
  pipeline?: string[]
  /** holds personal or confidential data: hide from roles that do not need it */
  sensitive?: boolean
}

export interface LibWorkflow {
  name: string
  module: string
  trigger: TriggerType
  action: ActionType
  note: string
}

export interface LibDashboard {
  name: string
  widgets: { title: string; module: string; agg: 'count' | 'sum' | 'avg'; field?: string }[]
}

export interface LibRole {
  name: string
  description: string
  grants: PermissionKey[]
}

export interface IndustryPackage {
  id: string
  label: string
  /** words that signal the industry; multi-word phrases count double */
  keywords: string[]
  subcategories: { id: string; label: string; keywords: string[] }[]
  modules: LibModule[]
  workflows: LibWorkflow[]
  dashboards: LibDashboard[]
  roles: LibRole[]
  /** ids of src/templates BUILTIN_TEMPLATES that overlap this package */
  templateIds: string[]
  /** domain rules a good design of this industry follows */
  notes: string[]
}

// ---- compact field syntax: "*Name:type=a|b|c"  (* required, # unique) ------------------------------------------------

const TYPES = new Set<string>(FIELD_TYPES_AI)

export function parseField(spec: string): LibField {
  let s = spec
  let required = false
  let unique = false
  for (;;) {
    if (s.startsWith('*')) required = true
    else if (s.startsWith('#')) unique = true
    else break
    s = s.slice(1)
  }
  const [head, optionsRaw] = s.split('=')
  const ix = head.lastIndexOf(':')
  const name = head.slice(0, ix)
  const type = head.slice(ix + 1)
  if (!TYPES.has(type)) throw new Error(`industry-library: unsupported field type "${type}" in "${spec}"`)
  const out: LibField = { name, type: type as FieldTypeName }
  if (required) out.required = true
  if (unique) out.unique = true
  if (optionsRaw) out.options = optionsRaw.split('|')
  if (type === 'email') out.validation = 'valid e-mail address'
  if (type === 'phone') out.validation = 'phone number, digits and + - ( ) only'
  if (type === 'currency') out.validation = 'amount of at least 0'
  if (type === 'percentage') out.validation = 'between 0 and 100'
  if (unique) out.validation = `${out.validation ? `${out.validation}; ` : ''}unique per record`
  return out
}

const m = (id: string, name: string, singular: string, kind: ModuleKind, core: boolean, parents: string[], fields: string[], extra: { pipeline?: string[]; sensitive?: boolean } = {}): LibModule => ({ id, name, singular, kind, core, parents, fields: fields.map(parseField), ...extra })

const READ: PermissionKey[] = ['viewModules']
const WORK: PermissionKey[] = ['viewModules', 'createRecords', 'editRecords']
const MANAGE: PermissionKey[] = ['viewModules', 'createRecords', 'editRecords', 'deleteRecords', 'exportData', 'manageDashboards']

export const INDUSTRY_PACKAGES: IndustryPackage[] = [
  {
    id: 'real_estate',
    label: 'Real estate and letting',
    keywords: ['tenant', 'tenants', 'landlord', 'landlords', 'property', 'properties', 'letting', 'lettings', 'rent', 'tenancy', 'tenancies', 'lease', 'estate agent', 'real estate', 'viewing', 'viewings', 'realtor', 'listing', 'listings', 'rental', 'rentals', 'agent', 'vendor', 'buyer'],
    subcategories: [
      { id: 'letting', label: 'Letting agency', keywords: ['tenant', 'landlord', 'tenancy', 'rent', 'lease', 'letting', 'rental'] },
      { id: 'sales', label: 'Estate agency (sales)', keywords: ['buyer', 'vendor', 'offer', 'listing', 'sale', 'sales agent'] },
      { id: 'property_management', label: 'Property management', keywords: ['maintenance', 'block', 'hoa', 'facility', 'caretaker'] },
    ],
    modules: [
      m('landlords', 'Landlords', 'Landlord', 'entity', true, [], ['*Full name:shortText', '*Email:email', 'Phone:phone', 'Address:address', 'Bank details on file:yesNo', 'Notes:longText']),
      m('properties', 'Properties', 'Property', 'entity', true, ['landlords'], ['*Address:address', 'Property type:dropdown=Flat|House|Studio|Room|Commercial', 'Bedrooms:number', 'Monthly rent:currency', 'Status:dropdown=Available|Let|Under offer|Maintenance', 'Photos:image', 'Description:longText']),
      m('tenants', 'Tenants', 'Tenant', 'entity', true, [], ['*Full name:shortText', '*Email:email', 'Phone:phone', 'Date of birth:date', 'Right to rent checked:yesNo', 'Employer:shortText', 'Notes:longText'], { sensitive: true }),
      m('tenancies', 'Tenancies', 'Tenancy', 'transaction', true, ['properties', 'tenants'], ['*Start date:date', '*End date:date', '*Monthly rent:currency', 'Deposit:currency', 'Status:dropdown=Pending|Active|Notice given|Ended', 'Agreement:document'], { pipeline: ['Pending', 'Active', 'Notice given', 'Ended'] }),
      m('rent_payments', 'Rent payments', 'Rent payment', 'ledger', true, ['tenancies'], ['*Amount:currency', '*Paid on:date', 'Method:dropdown=Bank transfer|Card|Cash|Standing order', 'Reference:shortText', 'Kind:dropdown=Payment|Refund']),
      m('viewings', 'Viewings', 'Viewing', 'log', false, ['properties'], ['*Viewing date:datetime', '*Visitor name:shortText', 'Visitor phone:phone', 'Outcome:dropdown=Booked|Attended|Interested|Not interested|No show', 'Notes:longText']),
      m('maintenance_requests', 'Maintenance requests', 'Maintenance request', 'transaction', false, ['properties'], ['*Issue:shortText', 'Priority:dropdown=Low|Normal|High|Urgent', 'Status:dropdown=Open|In progress|Resolved', 'Reported on:date', 'Cost:currency', 'Photos:image'], { pipeline: ['Open', 'In progress', 'Resolved'] }),
    ],
    workflows: [
      { name: 'Rent due reminder task', module: 'tenancies', trigger: 'date_reached', action: 'create_task', note: 'creates an in-app task a few days before rent is due (no e-mail or SMS is sent)' },
      { name: 'Tenancy ending soon', module: 'tenancies', trigger: 'date_reached', action: 'notify', note: 'in-app notification 60 days before the end date' },
      { name: 'Follow up after a viewing', module: 'viewings', trigger: 'record_created', action: 'create_followup', note: 'follow-up task two days after a viewing' },
    ],
    dashboards: [{ name: 'Lettings overview', widgets: [{ title: 'Active tenancies', module: 'tenancies', agg: 'count' }, { title: 'Rent collected', module: 'rent_payments', agg: 'sum', field: 'amount' }, { title: 'Open maintenance', module: 'maintenance_requests', agg: 'count' }] }],
    roles: [{ name: 'Letting agent', description: 'Works tenancies and viewings; cannot delete or export', grants: WORK }, { name: 'Accounts', description: 'Reads tenancies and records payments', grants: ['viewModules', 'createRecords', 'exportData'] }],
    templateIds: ['other-real-estate', 'other-property-mgmt'],
    notes: ['A tenancy links one property to one tenant; rent payments belong to the tenancy, never to the tenant directly.', 'Deposits and rent are money: one currency, ledger rows are append-only (a refund is a row, not an edit).'],
  },
  {
    id: 'education',
    label: 'School and education',
    keywords: ['student', 'students', 'school', 'class', 'classes', 'teacher', 'teachers', 'attendance', 'fees', 'course', 'courses', 'admission', 'admissions', 'academy', 'college', 'pupil', 'pupils', 'grade', 'grades', 'tutor', 'tuition', 'enrolment', 'enrollment', 'curriculum', 'exam'],
    subcategories: [
      { id: 'school', label: 'School', keywords: ['school', 'pupil', 'class', 'parent', 'guardian', 'grade'] },
      { id: 'tutoring', label: 'Tutoring / academy', keywords: ['tutor', 'tuition', 'academy', 'lesson', 'coaching'] },
      { id: 'higher_ed', label: 'College / university', keywords: ['college', 'university', 'course', 'module', 'semester', 'lecturer'] },
    ],
    modules: [
      m('classes', 'Classes', 'Class', 'entity', true, [], ['*Class name:shortText', 'Grade or level:shortText', 'Academic year:shortText', 'Room:shortText', 'Capacity:number']),
      m('teachers', 'Teachers', 'Teacher', 'entity', false, [], ['*Full name:shortText', '*Email:email', 'Phone:phone', 'Subject:shortText', 'Start date:date']),
      m('students', 'Students', 'Student', 'entity', true, ['classes'], ['*Full name:shortText', '#Admission number:autoId', 'Date of birth:date', 'Guardian name:shortText', 'Guardian phone:phone', 'Guardian email:email', 'Status:dropdown=Enquiry|Enrolled|Graduated|Withdrawn', 'Address:address'], { pipeline: ['Enquiry', 'Enrolled', 'Graduated', 'Withdrawn'], sensitive: true }),
      m('attendance', 'Attendance', 'Attendance record', 'log', true, ['students'], ['*Date:date', '*Status:dropdown=Present|Absent|Late|Excused', 'Note:shortText']),
      m('fee_charges', 'Fee charges', 'Fee charge', 'transaction', true, ['students'], ['*Description:shortText', '*Amount:currency', '*Due date:date', 'Status:dropdown=Unpaid|Part paid|Paid|Overdue']),
      m('fee_payments', 'Fee payments', 'Fee payment', 'ledger', true, ['fee_charges'], ['*Amount:currency', '*Paid on:date', 'Method:dropdown=Cash|Card|Bank transfer|Cheque', 'Receipt number:shortText']),
      m('exam_results', 'Exam results', 'Exam result', 'log', false, ['students'], ['*Subject:shortText', '*Score:number', 'Out of:number', 'Exam date:date', 'Grade:shortText']),
    ],
    workflows: [
      { name: 'Fee overdue task', module: 'fee_charges', trigger: 'date_reached', action: 'create_task', note: 'task for the accounts team on the due date (no SMS or e-mail is sent)' },
      { name: 'Absence follow-up', module: 'attendance', trigger: 'field_changed', action: 'create_followup', note: 'follow-up task when a student is marked Absent' },
    ],
    dashboards: [{ name: 'School overview', widgets: [{ title: 'Students enrolled', module: 'students', agg: 'count' }, { title: 'Fees collected', module: 'fee_payments', agg: 'sum', field: 'amount' }, { title: 'Absences', module: 'attendance', agg: 'count' }] }],
    roles: [{ name: 'Teacher', description: 'Takes attendance and reads students; no fee access', grants: WORK }, { name: 'Accounts clerk', description: 'Records fee payments', grants: ['viewModules', 'createRecords', 'editRecords', 'exportData'] }],
    templateIds: [],
    notes: ['Students belong to a class; attendance and fees belong to the student.', 'Fee balance = charges - payments, calculated, never typed.', 'Student records are personal data: restrict who can see guardian contact details.'],
  },
  {
    id: 'healthcare',
    label: 'Clinic and healthcare',
    keywords: ['patient', 'patients', 'clinic', 'doctor', 'doctors', 'appointment', 'appointments', 'treatment', 'treatments', 'dentist', 'dental', 'medical', 'prescription', 'diagnosis', 'physio', 'therapist', 'practitioner', 'nurse', 'healthcare', 'surgery', 'hospital'],
    subcategories: [
      { id: 'dental', label: 'Dental practice', keywords: ['dentist', 'dental', 'orthodontic'] },
      { id: 'physio', label: 'Physiotherapy / therapy', keywords: ['physio', 'therapist', 'therapy', 'chiropractor'] },
      { id: 'general', label: 'General clinic', keywords: ['clinic', 'doctor', 'gp', 'medical'] },
    ],
    modules: [
      m('practitioners', 'Practitioners', 'Practitioner', 'entity', true, [], ['*Full name:shortText', 'Specialty:shortText', '*Email:email', 'Phone:phone', 'Working days:checkboxes=Mon|Tue|Wed|Thu|Fri|Sat|Sun']),
      m('patients', 'Patients', 'Patient', 'entity', true, [], ['*Full name:shortText', '*Date of birth:date', 'Phone:phone', 'Email:email', 'Address:address', 'Emergency contact:shortText', 'Allergies:longText', 'Consent given:yesNo'], { sensitive: true }),
      m('appointments', 'Appointments', 'Appointment', 'transaction', true, ['patients', 'practitioners'], ['*Start:datetime', 'Duration (minutes):number', 'Reason:shortText', 'Status:dropdown=Booked|Confirmed|Attended|Cancelled|No show', 'Notes:longText'], { pipeline: ['Booked', 'Confirmed', 'Attended', 'Cancelled', 'No show'] }),
      m('treatments', 'Treatments', 'Treatment', 'transaction', true, ['patients'], ['*Treatment:shortText', '*Date:date', 'Cost:currency', 'Clinical notes:longText', 'Follow-up date:date'], { sensitive: true }),
      m('invoices', 'Invoices', 'Invoice', 'transaction', false, ['patients'], ['*Invoice number:autoId', '*Amount:currency', '*Issued on:date', 'Status:dropdown=Draft|Sent|Paid|Overdue']),
      m('prescriptions', 'Prescriptions', 'Prescription', 'log', false, ['patients'], ['*Medication:shortText', 'Dosage:shortText', 'Issued on:date', 'Repeat:yesNo'], { sensitive: true }),
    ],
    workflows: [
      { name: 'Follow-up after treatment', module: 'treatments', trigger: 'date_reached', action: 'create_followup', note: 'task on the follow-up date' },
      { name: 'No-show task', module: 'appointments', trigger: 'status_changed', action: 'create_task', note: 'task to rebook when an appointment becomes No show' },
    ],
    dashboards: [{ name: 'Clinic overview', widgets: [{ title: "Today's appointments", module: 'appointments', agg: 'count' }, { title: 'Active patients', module: 'patients', agg: 'count' }, { title: 'Revenue', module: 'invoices', agg: 'sum', field: 'amount' }] }],
    roles: [{ name: 'Reception', description: 'Books appointments; cannot see clinical notes', grants: WORK }, { name: 'Clinician', description: 'Reads patients and writes treatments', grants: WORK }],
    templateIds: [],
    notes: ['Health data is sensitive: clinical notes, allergies and prescriptions are hidden from reception through field-level access.', 'An appointment links one patient to one practitioner.'],
  },
  {
    id: 'agency',
    label: 'Agency and consultancy',
    keywords: ['agency', 'client', 'clients', 'campaign', 'campaigns', 'retainer', 'deliverable', 'deliverables', 'brief', 'creative', 'marketing', 'timesheet', 'consultancy', 'consulting', 'freelance', 'studio', 'design agency', 'proposal'],
    subcategories: [
      { id: 'marketing', label: 'Marketing / creative agency', keywords: ['marketing', 'campaign', 'creative', 'seo', 'social media'] },
      { id: 'consulting', label: 'Consultancy', keywords: ['consulting', 'consultancy', 'consultant', 'advisory'] },
      { id: 'software', label: 'Software / web agency', keywords: ['web design', 'development', 'software', 'app development'] },
    ],
    modules: [
      m('clients', 'Clients', 'Client', 'entity', true, [], ['*Company name:shortText', 'Contact name:shortText', '*Email:email', 'Phone:phone', 'Website:website', 'Status:dropdown=Prospect|Active|Paused|Former', 'Notes:longText']),
      m('projects', 'Projects', 'Project', 'entity', true, ['clients'], ['*Project name:shortText', 'Start date:date', 'Deadline:date', 'Budget:currency', 'Status:dropdown=Briefing|In progress|In review|Delivered|On hold', 'Brief:document'], { pipeline: ['Briefing', 'In progress', 'In review', 'Delivered'] }),
      m('deliverables', 'Deliverables', 'Deliverable', 'transaction', true, ['projects'], ['*Title:shortText', 'Due date:date', 'Status:dropdown=To do|In progress|Review|Approved', 'Assignee:user', 'Files:file']),
      m('time_entries', 'Time entries', 'Time entry', 'log', false, ['projects'], ['*Date:date', '*Hours:number', 'Person:user', 'Billable:yesNo', 'Notes:shortText']),
      m('invoices', 'Invoices', 'Invoice', 'transaction', false, ['clients'], ['*Invoice number:autoId', '*Amount:currency', '*Issued on:date', 'Due date:date', 'Status:dropdown=Draft|Sent|Paid|Overdue']),
    ],
    workflows: [
      { name: 'Deadline approaching', module: 'projects', trigger: 'date_reached', action: 'notify', note: 'in-app notification 3 days before the deadline' },
      { name: 'Review follow-up', module: 'deliverables', trigger: 'status_changed', action: 'create_task', note: 'task for the account lead when a deliverable moves to Review' },
    ],
    dashboards: [{ name: 'Agency overview', widgets: [{ title: 'Active projects', module: 'projects', agg: 'count' }, { title: 'Open deliverables', module: 'deliverables', agg: 'count' }, { title: 'Invoiced', module: 'invoices', agg: 'sum', field: 'amount' }] }],
    roles: [{ name: 'Account manager', description: 'Manages clients and projects', grants: WORK }, { name: 'Team member', description: 'Updates deliverables and time', grants: ['viewModules', 'createRecords', 'editRecords'] }],
    templateIds: ['other-project-mgmt', 'sales-quotes'],
    notes: ['Clients own projects; projects own deliverables and time. Invoices belong to the client.'],
  },
  {
    id: 'sales_b2b',
    label: 'Sales and B2B',
    keywords: ['lead', 'leads', 'deal', 'deals', 'pipeline', 'opportunity', 'opportunities', 'account', 'accounts', 'quote', 'quotes', 'b2b', 'sales', 'prospect', 'prospects', 'saas', 'crm', 'outreach', 'forecast', 'sales rep', 'customer', 'customers'],
    subcategories: [
      { id: 'saas', label: 'SaaS sales', keywords: ['saas', 'subscription', 'trial', 'demo', 'mrr'] },
      { id: 'field_sales', label: 'Field / account sales', keywords: ['account', 'territory', 'rep', 'visit'] },
    ],
    modules: [
      m('accounts', 'Accounts', 'Account', 'entity', true, [], ['*Company name:shortText', 'Industry:shortText', 'Website:website', 'Size:dropdown=1-10|11-50|51-200|200+', 'Owner:user', 'Address:address']),
      m('contacts', 'Contacts', 'Contact', 'entity', true, ['accounts'], ['*Full name:shortText', 'Job title:shortText', '*Email:email', 'Phone:phone', 'Primary contact:yesNo']),
      m('leads', 'Leads', 'Lead', 'entity', false, [], ['*Name:shortText', 'Company:shortText', 'Email:email', 'Phone:phone', 'Source:dropdown=Website|Referral|Event|Cold outreach|Other', 'Status:dropdown=New|Contacted|Qualified|Disqualified'], { pipeline: ['New', 'Contacted', 'Qualified', 'Disqualified'] }),
      m('deals', 'Deals', 'Deal', 'transaction', true, ['accounts', 'contacts'], ['*Deal name:shortText', '*Value:currency', 'Expected close date:date', 'Probability:percentage', 'Stage:dropdown=Prospecting|Qualified|Proposal|Negotiation|Won|Lost', 'Owner:user'], { pipeline: ['Prospecting', 'Qualified', 'Proposal', 'Negotiation', 'Won', 'Lost'] }),
      m('activities', 'Activities', 'Activity', 'log', false, ['deals'], ['*Type:dropdown=Call|Meeting|Email|Note', '*Date:datetime', 'Summary:longText', 'Owner:user']),
      m('quotes', 'Quotes', 'Quote', 'transaction', false, ['deals'], ['*Quote number:autoId', '*Amount:currency', 'Valid until:date', 'Status:dropdown=Draft|Sent|Accepted|Rejected']),
    ],
    workflows: [
      { name: 'Follow up a new deal', module: 'deals', trigger: 'record_created', action: 'create_followup', note: 'follow-up task three days after a deal is created' },
      { name: 'Deal won notification', module: 'deals', trigger: 'status_changed', action: 'notify', note: 'in-app notification when the stage becomes Won' },
    ],
    dashboards: [{ name: 'Sales overview', widgets: [{ title: 'Open deals', module: 'deals', agg: 'count' }, { title: 'Pipeline value', module: 'deals', agg: 'sum', field: 'value' }, { title: 'New leads', module: 'leads', agg: 'count' }] }],
    roles: [{ name: 'Sales rep', description: 'Works own accounts, contacts and deals', grants: WORK }, { name: 'Sales manager', description: 'Sees everything and exports', grants: MANAGE }],
    templateIds: ['sales-pipeline', 'sales-accounts', 'sales-quotes', 'lead-capture'],
    notes: ['Deals are many-to-one to an account and a contact; the stage is a pipeline on the deal only.', 'Pipeline value is a sum of deal value, never typed.'],
  },
  {
    id: 'recruiting',
    label: 'Recruiting and staffing',
    keywords: ['candidate', 'candidates', 'recruit', 'recruiter', 'recruiting', 'recruitment', 'vacancy', 'vacancies', 'job', 'jobs', 'applicant', 'applicants', 'interview', 'interviews', 'hiring', 'staffing', 'placement', 'placements', 'resume', 'cv', 'headhunter', 'talent'],
    subcategories: [
      { id: 'agency', label: 'Recruitment agency', keywords: ['agency', 'placement', 'client', 'headhunter', 'fee'] },
      { id: 'in_house', label: 'In-house hiring', keywords: ['in-house', 'our company', 'hiring manager', 'hr'] },
    ],
    modules: [
      m('clients', 'Clients', 'Client', 'entity', false, [], ['*Company name:shortText', 'Contact name:shortText', 'Email:email', 'Phone:phone', 'Fee percentage:percentage']),
      m('jobs', 'Jobs', 'Job', 'entity', true, ['clients'], ['*Job title:shortText', 'Location:shortText', 'Salary range:shortText', 'Status:dropdown=Open|On hold|Filled|Closed', 'Opened on:date', 'Description:longText']),
      m('candidates', 'Candidates', 'Candidate', 'entity', true, [], ['*Full name:shortText', '*Email:email', 'Phone:phone', 'Current role:shortText', 'Source:dropdown=LinkedIn|Referral|Job board|Agency|Other', 'Resume:document', 'Rating:rating'], { sensitive: true }),
      m('applications', 'Applications', 'Application', 'transaction', true, ['jobs', 'candidates'], ['*Applied on:date', 'Stage:dropdown=Sourced|Screening|Interview|Offer|Hired|Rejected', 'Notes:longText'], { pipeline: ['Sourced', 'Screening', 'Interview', 'Offer', 'Hired', 'Rejected'] }),
      m('interviews', 'Interviews', 'Interview', 'log', false, ['applications'], ['*Interview date:datetime', 'Round:dropdown=Phone screen|Technical|Culture fit|Final', 'Interviewer:user', 'Score:rating', 'Feedback:longText']),
    ],
    workflows: [
      { name: 'Interview feedback task', module: 'interviews', trigger: 'record_created', action: 'create_task', note: 'task to record feedback after an interview' },
      { name: 'Offer stage notification', module: 'applications', trigger: 'status_changed', action: 'notify', note: 'in-app notification when an application reaches Offer' },
    ],
    dashboards: [{ name: 'Hiring overview', widgets: [{ title: 'Open jobs', module: 'jobs', agg: 'count' }, { title: 'Active applications', module: 'applications', agg: 'count' }, { title: 'Candidates', module: 'candidates', agg: 'count' }] }],
    roles: [{ name: 'Recruiter', description: 'Manages candidates and applications', grants: WORK }, { name: 'Hiring manager', description: 'Reads applications and interviews', grants: READ }],
    templateIds: ['hr-recruitment', 'hr-job-applications', 'hr-interview-tracking', 'other-recruitment-agency'],
    notes: ['An application links one candidate to one job and carries the pipeline stage; candidates are reusable across jobs.', 'Resumes are personal data: limit access.'],
  },
  {
    id: 'fitness',
    label: 'Gym and fitness',
    keywords: ['gym', 'member', 'members', 'membership', 'memberships', 'trainer', 'trainers', 'workout', 'fitness', 'personal training', 'check-in', 'studio', 'yoga', 'pilates', 'crossfit', 'class booking'],
    subcategories: [
      { id: 'gym', label: 'Gym', keywords: ['gym', 'workout', 'equipment', 'check-in'] },
      { id: 'studio', label: 'Studio / classes', keywords: ['yoga', 'pilates', 'studio', 'class', 'spin'] },
      { id: 'pt', label: 'Personal training', keywords: ['personal training', 'pt', 'coach', 'client sessions'] },
    ],
    modules: [
      m('members', 'Members', 'Member', 'entity', true, [], ['*Full name:shortText', '*Email:email', 'Phone:phone', 'Date of birth:date', 'Emergency contact:shortText', 'Joined on:date', 'Status:dropdown=Trial|Active|Frozen|Cancelled'], { sensitive: true }),
      m('memberships', 'Memberships', 'Membership', 'transaction', true, ['members'], ['*Plan:dropdown=Monthly|Quarterly|Annual|Pay as you go', '*Start date:date', 'End date:date', 'Price:currency', 'Status:dropdown=Active|Expired|Cancelled']),
      m('trainers', 'Trainers', 'Trainer', 'entity', false, [], ['*Full name:shortText', 'Email:email', 'Phone:phone', 'Speciality:shortText']),
      m('classes', 'Classes', 'Class', 'entity', false, ['trainers'], ['*Class name:shortText', '*Start:datetime', 'Capacity:number', 'Room:shortText']),
      m('bookings', 'Bookings', 'Booking', 'transaction', false, ['classes', 'members'], ['*Booked on:date', 'Status:dropdown=Booked|Attended|Cancelled|No show']),
      m('check_ins', 'Check-ins', 'Check-in', 'log', false, ['members'], ['*Time:datetime', 'Notes:shortText']),
    ],
    workflows: [
      { name: 'Membership ending soon', module: 'memberships', trigger: 'date_reached', action: 'create_task', note: 'task to contact the member a week before the end date' },
      { name: 'Frozen member check', module: 'members', trigger: 'status_changed', action: 'notify', note: 'in-app notification when a member becomes Frozen' },
    ],
    dashboards: [{ name: 'Gym overview', widgets: [{ title: 'Active members', module: 'members', agg: 'count' }, { title: 'Membership revenue', module: 'memberships', agg: 'sum', field: 'price' }, { title: 'Check-ins', module: 'check_ins', agg: 'count' }] }],
    roles: [{ name: 'Front desk', description: 'Checks members in and sells memberships', grants: WORK }, { name: 'Trainer', description: 'Reads members and classes', grants: READ }],
    templateIds: [],
    notes: ['A membership belongs to a member; bookings join a class and a member.', 'Emergency contacts and health notes are personal data.'],
  },
  {
    id: 'ecommerce',
    label: 'E-commerce and retail',
    keywords: ['shop', 'store', 'product', 'products', 'order', 'orders', 'inventory', 'sku', 'shipping', 'cart', 'ecommerce', 'e-commerce', 'retail', 'supplier', 'suppliers', 'stock', 'warehouse', 'shopify', 'fulfilment', 'fulfillment', 'returns'],
    subcategories: [
      { id: 'online_store', label: 'Online store', keywords: ['online store', 'ecommerce', 'e-commerce', 'shopify', 'cart', 'website orders'] },
      { id: 'retail_shop', label: 'Retail shop', keywords: ['shop', 'till', 'in-store', 'retail'] },
      { id: 'wholesale', label: 'Wholesale / distribution', keywords: ['wholesale', 'distributor', 'warehouse', 'bulk'] },
    ],
    modules: [
      m('customers', 'Customers', 'Customer', 'entity', true, [], ['*Full name:shortText', '*Email:email', 'Phone:phone', 'Shipping address:address', 'Marketing consent:yesNo']),
      m('suppliers', 'Suppliers', 'Supplier', 'entity', false, [], ['*Company name:shortText', 'Contact:shortText', 'Email:email', 'Phone:phone', 'Lead time (days):number']),
      m('products', 'Products', 'Product', 'entity', true, ['suppliers'], ['*Product name:shortText', '#SKU:shortText', 'Price:currency', 'Cost:currency', 'In stock:number', 'Reorder level:number', 'Image:image']),
      m('orders', 'Orders', 'Order', 'transaction', true, ['customers'], ['*Order number:autoId', '*Order date:date', 'Status:dropdown=New|Paid|Packed|Shipped|Delivered|Cancelled', 'Total:currency', 'Notes:longText'], { pipeline: ['New', 'Paid', 'Packed', 'Shipped', 'Delivered'] }),
      m('order_items', 'Order items', 'Order item', 'junction', true, ['orders', 'products'], ['*Quantity:number', '*Unit price:currency']),
      m('shipments', 'Shipments', 'Shipment', 'transaction', false, ['orders'], ['*Carrier:shortText', 'Tracking number:shortText', 'Shipped on:date', 'Status:dropdown=Pending|In transit|Delivered|Delayed']),
      m('returns', 'Returns', 'Return', 'transaction', false, ['orders'], ['*Reason:shortText', 'Requested on:date', 'Status:dropdown=Requested|Approved|Received|Refunded|Rejected', 'Refund amount:currency']),
    ],
    workflows: [
      { name: 'Low stock task', module: 'products', trigger: 'field_changed', action: 'create_task', note: 'task to reorder when stock falls to the reorder level (condition on the field)' },
      { name: 'Order shipped notification', module: 'orders', trigger: 'status_changed', action: 'notify', note: 'in-app notification when an order becomes Shipped (customers are not e-mailed)' },
    ],
    dashboards: [{ name: 'Shop overview', widgets: [{ title: 'Orders', module: 'orders', agg: 'count' }, { title: 'Revenue', module: 'orders', agg: 'sum', field: 'total' }, { title: 'Products', module: 'products', agg: 'count' }] }],
    roles: [{ name: 'Fulfilment', description: 'Updates orders and shipments', grants: WORK }, { name: 'Buyer', description: 'Manages products and suppliers', grants: WORK }],
    templateIds: ['other-inventory', 'other-logistics'],
    notes: ['Orders have items (junction to products); never store product lists as text.', 'Payment gateways and storefront sync are not available: orders are entered or imported.'],
  },
  {
    id: 'hospitality',
    label: 'Restaurants and hospitality',
    keywords: ['restaurant', 'restaurants', 'cafe', 'café', 'menu', 'reservation', 'reservations', 'table', 'tables', 'booking', 'bookings', 'guest', 'guests', 'chef', 'hotel', 'catering', 'bar', 'hostel', 'bnb', 'hospitality', 'waiter', 'kitchen'],
    subcategories: [
      { id: 'restaurant', label: 'Restaurant / cafe', keywords: ['restaurant', 'cafe', 'menu', 'chef', 'kitchen', 'table'] },
      { id: 'hotel', label: 'Hotel / hostel / B&B', keywords: ['hotel', 'hostel', 'bnb', 'room', 'check-in', 'guest'] },
      { id: 'catering', label: 'Catering / events', keywords: ['catering', 'event', 'banquet'] },
    ],
    modules: [
      m('guests', 'Guests', 'Guest', 'entity', true, [], ['*Full name:shortText', 'Phone:phone', 'Email:email', 'Dietary needs:tags', 'Notes:longText', 'VIP:yesNo']),
      m('reservations', 'Reservations', 'Reservation', 'transaction', true, ['guests'], ['*Date and time:datetime', '*Party size:number', 'Table:shortText', 'Status:dropdown=Booked|Confirmed|Seated|Completed|Cancelled|No show', 'Special requests:longText'], { pipeline: ['Booked', 'Confirmed', 'Seated', 'Completed'] }),
      m('menu_items', 'Menu items', 'Menu item', 'entity', false, [], ['*Dish name:shortText', 'Category:dropdown=Starter|Main|Dessert|Drink|Side', 'Price:currency', 'Allergens:tags', 'Available:yesNo']),
      m('orders', 'Orders', 'Order', 'transaction', false, ['guests'], ['*Order time:datetime', 'Table:shortText', 'Status:dropdown=Open|Served|Paid|Cancelled', 'Total:currency']),
      m('suppliers', 'Suppliers', 'Supplier', 'entity', false, [], ['*Company name:shortText', 'Contact:shortText', 'Phone:phone', 'Email:email', 'Delivery days:checkboxes=Mon|Tue|Wed|Thu|Fri|Sat|Sun']),
      m('staff_shifts', 'Staff shifts', 'Shift', 'log', false, [], ['*Staff member:user', '*Date:date', 'Start:time', 'End:time', 'Role:shortText']),
    ],
    workflows: [
      { name: 'No-show task', module: 'reservations', trigger: 'status_changed', action: 'create_task', note: 'task to review the guest history when a booking becomes No show' },
      { name: 'Big party notice', module: 'reservations', trigger: 'record_created', action: 'notify', note: 'in-app notification for the manager when party size is large (condition on party size)' },
    ],
    dashboards: [{ name: 'Service overview', widgets: [{ title: 'Reservations', module: 'reservations', agg: 'count' }, { title: 'Guests', module: 'guests', agg: 'count' }, { title: 'Sales', module: 'orders', agg: 'sum', field: 'total' }] }],
    roles: [{ name: 'Host', description: 'Takes and edits reservations', grants: WORK }, { name: 'Manager', description: 'Everything including exports', grants: MANAGE }],
    templateIds: [],
    notes: ['Reservations belong to a guest. Dietary needs and allergens use tags so they can be filtered.', 'Guest reminders by SMS or WhatsApp are not available; use an in-app task for staff.'],
  },
  {
    id: 'nonprofit',
    label: 'Nonprofit and charity',
    keywords: ['donor', 'donors', 'donation', 'donations', 'charity', 'nonprofit', 'non-profit', 'volunteer', 'volunteers', 'fundraising', 'grant', 'grants', 'ngo', 'campaign', 'pledge', 'gift aid', 'beneficiary', 'beneficiaries', 'foundation'],
    subcategories: [
      { id: 'fundraising', label: 'Fundraising', keywords: ['donor', 'donation', 'fundraising', 'pledge', 'gift aid'] },
      { id: 'volunteering', label: 'Volunteer programme', keywords: ['volunteer', 'shift', 'rota'] },
      { id: 'grants', label: 'Grant management', keywords: ['grant', 'funder', 'application'] },
    ],
    modules: [
      m('donors', 'Donors', 'Donor', 'entity', true, [], ['*Full name:shortText', '*Email:email', 'Phone:phone', 'Address:address', 'Gift Aid declaration:yesNo', 'Donor type:dropdown=Individual|Company|Trust|Foundation'], { sensitive: true }),
      m('campaigns', 'Campaigns', 'Campaign', 'entity', true, [], ['*Campaign name:shortText', 'Goal amount:currency', 'Start date:date', 'End date:date', 'Status:dropdown=Planned|Active|Completed']),
      m('donations', 'Donations', 'Donation', 'ledger', true, ['donors', 'campaigns'], ['*Amount:currency', '*Received on:date', 'Method:dropdown=Card|Bank transfer|Cash|Cheque', 'Recurring:yesNo', 'Reference:shortText']),
      m('volunteers', 'Volunteers', 'Volunteer', 'entity', false, [], ['*Full name:shortText', 'Email:email', 'Phone:phone', 'Skills:tags', 'Availability:checkboxes=Weekdays|Evenings|Weekends', 'Background check done:yesNo'], { sensitive: true }),
      m('events', 'Events', 'Event', 'entity', false, ['campaigns'], ['*Event name:shortText', '*Date:datetime', 'Location:address', 'Capacity:number']),
      m('grants', 'Grants', 'Grant', 'transaction', false, [], ['*Funder:shortText', 'Amount requested:currency', 'Deadline:date', 'Status:dropdown=Researching|Applied|Awarded|Declined'], { pipeline: ['Researching', 'Applied', 'Awarded', 'Declined'] }),
    ],
    workflows: [
      { name: 'Thank-you task for a new donation', module: 'donations', trigger: 'record_created', action: 'create_task', note: 'task to thank the donor (the thank-you e-mail itself is not sent by the app)' },
      { name: 'Grant deadline', module: 'grants', trigger: 'date_reached', action: 'notify', note: 'in-app notification 14 days before the deadline' },
    ],
    dashboards: [{ name: 'Fundraising overview', widgets: [{ title: 'Donations received', module: 'donations', agg: 'sum', field: 'amount' }, { title: 'Donors', module: 'donors', agg: 'count' }, { title: 'Volunteers', module: 'volunteers', agg: 'count' }] }],
    roles: [{ name: 'Fundraiser', description: 'Records donors and donations', grants: WORK }, { name: 'Volunteer coordinator', description: 'Manages volunteers and events', grants: WORK }],
    templateIds: [],
    notes: ['Donations are append-only ledger rows linked to a donor and (optionally) a campaign.', 'Donor and volunteer data is personal data: limit who can export it.'],
  },
  {
    id: 'legal',
    label: 'Law firm and legal',
    keywords: ['law', 'legal', 'solicitor', 'solicitors', 'attorney', 'lawyer', 'case', 'cases', 'matter', 'matters', 'court', 'billable', 'law firm', 'litigation', 'conveyancing', 'paralegal', 'counsel', 'barrister'],
    subcategories: [
      { id: 'litigation', label: 'Litigation', keywords: ['litigation', 'court', 'hearing', 'claim'] },
      { id: 'conveyancing', label: 'Conveyancing / property', keywords: ['conveyancing', 'completion', 'exchange', 'property'] },
      { id: 'general', label: 'General practice', keywords: ['solicitor', 'attorney', 'matter', 'law firm'] },
    ],
    modules: [
      m('clients', 'Clients', 'Client', 'entity', true, [], ['*Full name or company:shortText', '*Email:email', 'Phone:phone', 'Address:address', 'ID verified:yesNo', 'Conflict check done:yesNo'], { sensitive: true }),
      m('matters', 'Matters', 'Matter', 'entity', true, ['clients'], ['*Matter title:shortText', '#Matter reference:autoId', 'Practice area:dropdown=Litigation|Family|Property|Employment|Corporate|Other', 'Opened on:date', 'Status:dropdown=Intake|Open|On hold|Closed', 'Fee earner:user'], { pipeline: ['Intake', 'Open', 'On hold', 'Closed'], sensitive: true }),
      m('deadlines', 'Deadlines', 'Deadline', 'log', true, ['matters'], ['*Description:shortText', '*Due date:date', 'Type:dropdown=Court|Filing|Client|Internal', 'Status:dropdown=Pending|Done|Missed']),
      m('time_entries', 'Time entries', 'Time entry', 'log', false, ['matters'], ['*Date:date', '*Hours:number', 'Fee earner:user', 'Billable:yesNo', 'Narrative:longText']),
      m('invoices', 'Invoices', 'Invoice', 'transaction', false, ['matters'], ['*Invoice number:autoId', '*Amount:currency', '*Issued on:date', 'Status:dropdown=Draft|Sent|Paid|Overdue']),
      m('documents', 'Documents', 'Document', 'log', false, ['matters'], ['*Title:shortText', 'File:document', 'Uploaded on:date', 'Confidential:yesNo'], { sensitive: true }),
    ],
    workflows: [
      { name: 'Deadline reminder task', module: 'deadlines', trigger: 'date_reached', action: 'create_task', note: 'task for the fee earner 3 days before the due date (no outside e-mail)' },
      { name: 'Matter closed check', module: 'matters', trigger: 'status_changed', action: 'create_task', note: 'task to confirm final invoice when a matter closes' },
    ],
    dashboards: [{ name: 'Practice overview', widgets: [{ title: 'Open matters', module: 'matters', agg: 'count' }, { title: 'Upcoming deadlines', module: 'deadlines', agg: 'count' }, { title: 'Billed', module: 'invoices', agg: 'sum', field: 'amount' }] }],
    roles: [{ name: 'Fee earner', description: 'Works own matters', grants: WORK }, { name: 'Billing', description: 'Raises invoices', grants: ['viewModules', 'createRecords', 'editRecords', 'exportData'] }],
    templateIds: [],
    notes: ['Client confidentiality: matters, documents and clients are sensitive and scoped to the fee earner.', 'A missed legal deadline is costly: deadlines are their own module with a status, not a date on the matter.'],
  },
  {
    id: 'construction',
    label: 'Construction and trades',
    keywords: ['construction', 'contractor', 'contractors', 'site', 'builder', 'subcontractor', 'subcontractors', 'job site', 'materials', 'tradesperson', 'plumber', 'electrician', 'roofing', 'renovation', 'snagging', 'estimate', 'tradie', 'building', 'trades'],
    subcategories: [
      { id: 'general_contractor', label: 'General contractor', keywords: ['general contractor', 'construction', 'subcontractor', 'site'] },
      { id: 'trades', label: 'Trades (plumbing, electrical...)', keywords: ['plumber', 'electrician', 'roofing', 'heating', 'callout'] },
      { id: 'renovation', label: 'Renovation / home improvement', keywords: ['renovation', 'kitchen', 'extension', 'refurbishment'] },
    ],
    modules: [
      m('clients', 'Clients', 'Client', 'entity', true, [], ['*Full name or company:shortText', '*Email:email', 'Phone:phone', 'Site address:address', 'Notes:longText']),
      m('projects', 'Projects', 'Project', 'entity', true, ['clients'], ['*Project name:shortText', 'Site address:address', 'Start date:date', 'Planned end date:date', 'Budget:currency', 'Status:dropdown=Quoted|Approved|In progress|Snagging|Completed'], { pipeline: ['Quoted', 'Approved', 'In progress', 'Snagging', 'Completed'] }),
      m('tasks', 'Job tasks', 'Job task', 'transaction', true, ['projects'], ['*Task:shortText', 'Due date:date', 'Status:dropdown=To do|In progress|Blocked|Done', 'Assigned to:user', 'Photos:image']),
      m('subcontractors', 'Subcontractors', 'Subcontractor', 'entity', false, [], ['*Company name:shortText', 'Trade:shortText', 'Phone:phone', 'Email:email', 'Insurance expiry:date']),
      m('material_orders', 'Material orders', 'Material order', 'transaction', false, ['projects'], ['*Item:shortText', 'Supplier:shortText', 'Quantity:number', 'Cost:currency', 'Delivery date:date', 'Status:dropdown=Ordered|Delivered|Returned']),
      m('invoices', 'Invoices', 'Invoice', 'transaction', false, ['projects'], ['*Invoice number:autoId', '*Amount:currency', '*Issued on:date', 'Status:dropdown=Draft|Sent|Paid|Overdue']),
      m('inspections', 'Inspections', 'Inspection', 'log', false, ['projects'], ['*Inspection date:date', 'Result:dropdown=Passed|Failed|Re-inspect', 'Inspector:shortText', 'Notes:longText', 'Photos:image']),
    ],
    workflows: [
      { name: 'Insurance expiry reminder', module: 'subcontractors', trigger: 'date_reached', action: 'create_task', note: 'task 30 days before a subcontractor insurance expires' },
      { name: 'Task blocked notification', module: 'tasks', trigger: 'status_changed', action: 'notify', note: 'in-app notification when a task becomes Blocked' },
    ],
    dashboards: [{ name: 'Projects overview', widgets: [{ title: 'Projects in progress', module: 'projects', agg: 'count' }, { title: 'Open tasks', module: 'tasks', agg: 'count' }, { title: 'Invoiced', module: 'invoices', agg: 'sum', field: 'amount' }] }],
    roles: [{ name: 'Site manager', description: 'Updates tasks and inspections', grants: WORK }, { name: 'Estimator', description: 'Prepares projects and budgets', grants: WORK }],
    templateIds: ['other-project-mgmt', 'other-truck-dispatch'],
    notes: ['Projects belong to a client; tasks, material orders, inspections and invoices belong to the project.', 'Budget versus invoiced and material cost are calculated, not typed.'],
  },
]

export const industryById = (id: string): IndustryPackage | undefined => INDUSTRY_PACKAGES.find((p) => p.id === id)

// ---- consulting the library -----------------------------------------------------------------------------------------

const words = (t: string) => t.toLowerCase().replace(/[^a-z0-9\-\s']/g, ' ').split(/\s+/).filter(Boolean)
const stem = (w: string) => (w.length > 3 && w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w)

/** how many keywords of a list appear in the text (a multi-word phrase counts double); returns the keywords that hit */
function hits(text: string, tokens: Set<string>, keywords: string[]): { score: number; matched: string[] } {
  const lower = ` ${text.toLowerCase()} `
  let score = 0
  const matched: string[] = []
  const seen = new Set<string>()
  for (const k of keywords) {
    const key = k.includes(' ') ? k : stem(k)
    if (seen.has(key)) continue
    const hit = k.includes(' ') || k.includes('-') ? lower.includes(` ${k}`) : tokens.has(key)
    if (hit) {
      seen.add(key)
      score += k.includes(' ') ? 2 : 1
      matched.push(k)
    }
  }
  return { score, matched }
}

export interface LibraryConsultation {
  /** always 'library': the packaged knowledge is read first, before any outside research (there is none in this app) */
  consulted: 'library'
  matched?: IndustryMatch
  /** the other packages that scored, strongest first, for transparency */
  candidates: { id: string; label: string; score: number }[]
}

/**
 * Pick the package that matches the text. A match needs at least two keyword hits (or one multi-word phrase) and a clear
 * lead over the runner-up; otherwise nothing matches and the architect works from the request alone.
 */
export function consultIndustryLibrary(text: string, packages: IndustryPackage[] = INDUSTRY_PACKAGES): LibraryConsultation {
  const tokens = new Set(words(text).map(stem))
  const scored = packages
    .map((p) => ({ p, ...hits(text, tokens, p.keywords) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
  const candidates = scored.slice(0, 4).map((x) => ({ id: x.p.id, label: x.p.label, score: x.score }))
  const top = scored[0]
  if (!top || top.score < 2) return { consulted: 'library', candidates }
  const second = scored[1]
  // "customers" and "crm" are generic sales words: a tie with another industry goes to the other industry
  if (second && second.score === top.score && top.p.id === 'sales_b2b') return { consulted: 'library', matched: matchOf(second.p, second.score, second.matched, text, tokens), candidates }
  if (second && second.score === top.score) return { consulted: 'library', candidates }
  return { consulted: 'library', matched: matchOf(top.p, top.score, top.matched, text, tokens), candidates }
}

function matchOf(p: IndustryPackage, score: number, matched: string[], text: string, tokens: Set<string>): IndustryMatch {
  const sub = p.subcategories.map((s) => ({ s, ...hits(text, tokens, s.keywords) })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score)[0]
  return { id: p.id, label: p.label, confidence: Math.min(0.95, 0.4 + score * 0.15), subcategory: sub ? { id: sub.s.id, label: sub.s.label } : undefined, matchedKeywords: matched.slice(0, 8) }
}
