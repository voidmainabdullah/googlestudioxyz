import type { DataFlowLink } from '#/types'
import { field, mod, rec } from './engine-fixtures'
import { WS } from './helpers'

const T = '2026-01-01T00:00:00.000Z'

/** Contacts → Companies, Deals → Contacts, Invoices → Deals, with a formula field and an automation. */
export const crmModules = () => [
  mod('mod_companies', 'Companies', [field('name', 'shortText', { label: 'Name' }), field('industry', 'dropdown', { label: 'Industry', options: [{ id: 'saas', label: 'SaaS' }, { id: 'retail', label: 'Retail' }] }), field('revenue', 'currency', { label: 'Revenue' })], { icon: 'Building2', color: '#3ea1ff', flowPos: { x: 40, y: 40 } }),
  mod('mod_contacts', 'Contacts', [
    field('full_name', 'shortText', { label: 'Full name' }),
    field('email', 'email', { label: 'Email' }),
    field('status', 'dropdown', { label: 'Status', options: [{ id: 'lead', label: 'Lead' }, { id: 'customer', label: 'Customer' }] }),
    field('lifetime_value', 'currency', { label: 'Lifetime value' }),
    field('company', 'relationship', { label: 'Company', relation: { moduleId: 'mod_companies', cardinality: 'many-to-one' } }),
  ], { icon: 'Users', color: '#7b68ee', flowPos: { x: 380, y: 40 } }),
  mod('mod_deals', 'Deals', [
    field('title', 'shortText', { label: 'Title' }),
    field('amount', 'currency', { label: 'Amount' }),
    field('weighted', 'formula', { label: 'Weighted amount', formula: '{amount} * 0.5' }),
    field('contact', 'relationship', { label: 'Contact', relation: { moduleId: 'mod_contacts', cardinality: 'many-to-one' } }),
    field('stage', 'dropdown', { label: 'Stage', options: [{ id: 'open', label: 'Open' }, { id: 'won', label: 'Won' }] }),
    field('close_date', 'date', { label: 'Close date' }),
    field('notes', 'longText', { label: 'Notes' }),
  ], { icon: 'Handshake', color: '#2dd4a7', flowPos: { x: 720, y: 40 } }),
  mod('mod_invoices', 'Invoices', [
    field('number', 'autoId', { label: 'Number' }),
    field('total', 'currency', { label: 'Total' }),
    field('deal', 'relationship', { label: 'Deal', relation: { moduleId: 'mod_deals', cardinality: 'many-to-one' } }),
    field('paid', 'yesNo', { label: 'Paid' }),
    field('memo', 'longText', { label: 'Memo' }),
  ], { icon: 'Receipt', color: '#ffa800', flowPos: { x: 720, y: 300 } }),
]

export const crmRecords = () => [
  rec('mod_companies', 'c1', { name: 'Acme', industry: 'saas', revenue: 120000 }),
  rec('mod_contacts', 'p1', { full_name: 'Ada Lovelace', email: 'ada@acme.test', status: 'customer', lifetime_value: 5400, company: 'c1' }),
  rec('mod_contacts', 'p2', { full_name: 'Alan Turing', email: '', status: 'lead', lifetime_value: 0 }),
  rec('mod_deals', 'd1', { title: 'Acme renewal', amount: 2400, stage: 'won', contact: 'p1' }),
  rec('mod_deals', 'd2', { title: 'Pilot', amount: 900, stage: 'open', contact: 'p2' }),
  rec('mod_deals', 'd3', { title: '', amount: null, stage: 'open' }),
]

export const crmFlow = (): DataFlowLink => ({
  id: 'flow_inv', workspaceId: WS, name: 'Won deal → invoice', enabled: true, sourceModuleId: 'mod_deals', targetModuleId: 'mod_invoices',
  trigger: { type: 'field_changed', fieldId: 'stage' }, conditions: [],
  action: { type: 'create_linked', mappings: [{ id: 'm1', sourceFieldId: 'amount', targetFieldId: 'total' }], defaults: {}, sets: [], linkField: { side: 'target', fieldId: 'deal' } },
  createdAt: T, updatedAt: T,
})
