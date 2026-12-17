import type { AdvancedWidgetConfig, DashboardWidgetShape } from '#/engine/schema'
import { uid } from '#/utils/id'
import * as M from './metrics'
import type { AdvData, AnalyticsInput, Range } from './metrics'

/**
 * The Advanced Analytics catalog shown in Edit dashboard › Add widget › Advanced Analytics. Every widget names its section,
 * its metric definition (shown in the picker and on the widget), the options a person can change, and how it is computed.
 * `sample` is ONLY used by the picker preview, which labels it "Preview"; a widget on a dashboard always computes from real data.
 */

export const ADV_SECTIONS = ['Overview', 'CRM', 'Sales', 'Financial', 'Communication', 'Support', 'Automation', 'Custom reports'] as const
export type AdvSection = (typeof ADV_SECTIONS)[number]

/** card look: the finance-bento gradients, or a glass tile */
export type Tone = 'blue' | 'graph' | 'pink' | 'copper' | 'green' | 'lime' | 'violet' | 'glass'

export interface AdvOptions {
  range?: boolean
  scope?: boolean
  goals?: boolean
  /** custom reports: one module, or up to four to compare */
  modules?: 'one' | 'many'
  field?: boolean
  groupBy?: boolean
  chart?: ('bar' | 'line' | 'donut')[]
}

export interface AdvancedWidgetDef {
  key: string
  title: string
  section: AdvSection
  description: string
  definition: string
  size: { w: number; h: number }
  tone: Tone
  defaultRange?: Range
  options: AdvOptions
  compute: (input: AnalyticsInput, cfg: AdvancedWidgetConfig) => AdvData
  sample: AdvData
}

const usd = { kind: 'money', currency: 'USD' } as const
const n = { kind: 'number' } as const
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const grow = (len: number, base: number, step: number, wobble: number) => Array.from({ length: len }, (_, i) => Math.round(base + step * i + Math.sin(i * 1.3) * wobble))

const OPT_STD: AdvOptions = { range: true, scope: true }

export const ADVANCED_WIDGETS: AdvancedWidgetDef[] = [
  // ---- Overview: the finance bento, split into separate widgets ----
  {
    key: 'pipeline_stream', title: 'Pipeline value stream', section: 'Overview', tone: 'blue', size: { w: 3, h: 2 }, defaultRange: '12m', options: OPT_STD,
    description: 'A stream of your deal value over time, split into won, open and lost.',
    definition: 'For each period end: the total amount of every deal created by then, split by its current stage (Won / Lost / any other stage = Open). The headline is won + open at the latest period.',
    compute: M.pipelineStream,
    sample: { kind: 'stream', labels: MONTHS, layers: [{ name: 'Won', values: grow(12, 14000, 2600, 900), color: M.PALETTE[0] }, { name: 'Open', values: grow(12, 12000, 1800, 1600), color: M.PALETTE[1] }, { name: 'Lost', values: grow(12, 4000, 900, 1200), color: M.PALETTE[2] }], total: 74800, delta: 41.2, deltaAbs: 21800, fmt: usd, caption: 'this year' },
  },
  {
    key: 'allocation_gauge', title: 'Deal allocation', section: 'Overview', tone: 'graph', size: { w: 1, h: 2 }, defaultRange: '12m', options: OPT_STD,
    description: 'Half gauge of won, open and lost deal value, with the win rate by value.',
    definition: 'Deals created in the period, summed by amount per outcome. Centre: won value ÷ (won + lost) value.',
    compute: M.allocationGauge,
    sample: { kind: 'gauge', center: 64, centerLabel: 'won by value', chip: '38 deals', fmt: usd, rows: [{ name: 'Won', value: 48200, share: 0.46, color: M.PALETTE[0] }, { name: 'Open', value: 29600, share: 0.28, color: M.PALETTE[1] }, { name: 'Lost', value: 27100, share: 0.26, color: M.PALETTE[2] }] },
  },
  {
    key: 'kpi_revenue', title: 'Revenue won', section: 'Overview', tone: 'lime', size: { w: 1, h: 1 }, defaultRange: '30d', options: OPT_STD,
    description: 'Accent tile: value of deals won in the period, with the change against the period before.',
    definition: 'Sum of the amount of deals in a Won stage whose close date (or the date they entered Won) falls in the period. Change = against the previous period of equal length.',
    compute: M.revenueTile,
    sample: { kind: 'accent', label: 'Revenue won', value: 18450, fmt: usd, delta: 12.4, caption: '9 won · last 30 days' },
  },
  {
    key: 'kpi_pipeline', title: 'Open pipeline', section: 'Overview', tone: 'glass', size: { w: 1, h: 1 }, options: { scope: true },
    description: 'Glass tile: value and number of open deals, with the probability-weighted share as ticks.',
    definition: 'Sum of the amount of deals not in a Won or Lost stage. Ticks: Σ(amount × probability) ÷ open value, when deals have a probability field.',
    compute: M.pipelineTile,
    sample: { kind: 'ticks', label: 'Open pipeline', value: 29600, fmt: usd, side: { label: 'open', value: '14' }, fill: 0.42, fillLabel: 'weighted' },
  },
  {
    key: 'kpi_upcoming', title: 'Next payments & closes', section: 'Overview', tone: 'glass', size: { w: 1, h: 1 }, options: { scope: true },
    description: 'Glass tile listing the next invoices due, or the next deals expected to close.',
    definition: 'The three unpaid invoices with the nearest due date from today. Without an Invoices module: the three open deals with the nearest expected close date.',
    compute: M.upcomingTile,
    sample: { kind: 'list', label: 'Invoices due', total: 6150, fmt: usd, items: [{ name: 'Acme retainer', date: 'Dec 3', value: 3200 }, { name: 'Northwind setup', date: 'Dec 6', value: 1850 }, { name: 'Globex audit', date: 'Dec 9', value: 1100 }] },
  },
  {
    key: 'kpi_goals', title: 'Goals', section: 'Overview', tone: 'glass', size: { w: 1, h: 1 }, defaultRange: '30d', options: { range: true, scope: true, goals: true },
    description: 'Glass tile with tick-bar progress towards a revenue goal and a deals-won goal.',
    definition: 'Won value and number of deals won in the period (by close date), each against the target you set in the widget settings.',
    compute: M.goalsTile,
    sample: { kind: 'goals', goals: [{ name: 'Revenue', current: 18450, target: 30000, fmt: usd }, { name: 'Deals won', current: 9, target: 12, fmt: n }] },
  },
  {
    key: 'cash_flow', title: 'Won vs lost flow', section: 'Overview', tone: 'pink', size: { w: 2, h: 2 }, defaultRange: '6m', options: OPT_STD,
    description: 'Mirrored waves: won value above the axis, lost value below, with last year as faint lines.',
    definition: 'Per month, by close date: sum of won deal amounts (above) and lost deal amounts (below). Faint lines: the same months a year earlier. Net = (won − lost) ÷ months.',
    compute: M.cashFlow,
    sample: { kind: 'flow', labels: MONTHS.slice(5, 11), top: { name: 'Won', values: [2400, 3600, 5400, 6400, 5000, 3400], previous: [2000, 3000, 4400, 5200, 4200, 2800] }, bottom: { name: 'Lost', values: [1200, 2200, 3800, 4600, 3400, 1800], previous: [1000, 1800, 3000, 3800, 2800, 1500] }, fmt: usd, net: 1600 },
  },
  {
    key: 'data_growth', title: 'Data growth by module', section: 'Overview', tone: 'copper', size: { w: 1, h: 2 }, options: { scope: true },
    description: 'Your three largest modules: share, 7-day sparkline of new records, and week-over-week change.',
    definition: 'Live records per module (trash excluded). Sparkline: records created per day over the last 7 days. Change: last 7 days against the 7 days before. Headline: all records, and records created in the last 24 hours.',
    compute: M.dataGrowth,
    sample: { kind: 'assets', total: 1284, recent: 23, segments: [{ name: 'Contacts', count: 612, share: 0.62, spark: [3, 5, 4, 7, 6, 8, 9], change: 18.2 }, { name: 'Deals', count: 256, share: 0.26, spark: [2, 1, 3, 2, 4, 2, 3], change: -4.1 }, { name: 'Companies', count: 118, share: 0.12, spark: [0, 1, 1, 2, 1, 3, 2], change: 33.3 }] },
  },
  {
    key: 'activity_volume', title: 'Activity volume', section: 'Overview', tone: 'green', size: { w: 1, h: 2 }, options: { scope: true },
    description: 'Capsule columns of workspace activity per day for the last 7 days; today is highlighted.',
    definition: 'Entries in the workspace activity log per day (records created, changed, deleted, and configuration changes). Bright part = records created. Change: against the 7 days before.',
    compute: M.activityVolume,
    sample: { kind: 'volume', labels: ['Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue'], values: [21, 12, 34, 4, 2, 19, 46], created: [8, 5, 12, 1, 0, 7, 15], total: 138, delta: 9.5 },
  },

  // ---- CRM ----
  {
    key: 'crm_contacts_growth', title: 'Contacts growth', section: 'CRM', tone: 'blue', size: { w: 2, h: 2 }, defaultRange: '12m', options: OPT_STD,
    description: 'New contacts per period and the total number of contacts.',
    definition: 'Contacts created in each period (by created date). Headline: all live contacts.',
    compute: M.contactsGrowth,
    sample: { kind: 'series', labels: MONTHS, series: [{ name: 'New contacts', values: grow(12, 18, 3, 6), color: M.PALETTE[0] }], fmt: n, chart: 'bar', caption: 'Last 12 months', headline: { label: 'Contacts · +412 new', value: '612' } },
  },
  {
    key: 'crm_companies', title: 'Companies', section: 'CRM', tone: 'violet', size: { w: 1, h: 1 }, defaultRange: '90d', options: OPT_STD,
    description: 'Total companies, new ones in the period and the trend.',
    definition: 'Live company records. New = created in the period; change = against the previous period of equal length.',
    compute: M.companiesStat,
    sample: { kind: 'stat', value: 118, fmt: n, caption: 'Companies in total', delta: 14.3, spark: grow(13, 2, 0.3, 2), extra: [{ label: 'New · last 90 days', value: '16' }] },
  },
  {
    key: 'crm_lead_conversion', title: 'Lead conversion', section: 'CRM', tone: 'green', size: { w: 2, h: 2 }, defaultRange: '90d', options: OPT_STD,
    description: 'Leads per status and the share that converted.',
    definition: 'Leads created in the period, counted per status. Converted = status labelled Converted / Won / Customer, as a share of those leads.',
    compute: M.leadConversion,
    sample: { kind: 'bars', items: [{ name: 'New', value: 24 }, { name: 'Contacted', value: 18 }, { name: 'Qualified', value: 11 }, { name: 'Converted', value: 9 }, { name: 'Lost', value: 6 }], fmt: n, caption: '68 leads', headline: { label: 'Converted', value: '13%' } },
  },

  // ---- Sales ----
  {
    key: 'sales_win_rate', title: 'Win rate', section: 'Sales', tone: 'lime', size: { w: 1, h: 1 }, defaultRange: '90d', options: OPT_STD,
    description: 'Share of closed deals that were won, with average won deal size.',
    definition: 'Deals closed in the period (by close date): won ÷ (won + lost), by count. Change in percentage points against the previous period.',
    compute: M.winRate,
    sample: { kind: 'stat', value: 58.3, fmt: { kind: 'percent' }, caption: 'Win rate · last 90 days', delta: 4.2, deltaUnit: 'pp', extra: [{ label: 'Won', value: '21' }, { label: 'Lost', value: '15' }, { label: 'Avg won deal', value: '$2,295' }] },
  },
  {
    key: 'sales_pipeline_stage', title: 'Pipeline by stage', section: 'Sales', tone: 'graph', size: { w: 2, h: 2 }, defaultRange: 'all', options: OPT_STD,
    description: 'Deal value in each stage of your pipeline.',
    definition: 'Sum of deal amounts per stage, for deals created in the period (all time = every deal). Open value = deals not in Won or Lost.',
    compute: M.pipelineByStage,
    sample: { kind: 'bars', items: [{ name: 'Prospecting', value: 14200 }, { name: 'Qualification', value: 9800 }, { name: 'Proposal', value: 7600 }, { name: 'Negotiation', value: 5200 }, { name: 'Won', value: 48200 }, { name: 'Lost', value: 27100 }], fmt: usd, caption: '112 deals', headline: { label: 'Open value', value: '$36,800' } },
  },
  {
    key: 'sales_cycle', title: 'Sales cycle', section: 'Sales', tone: 'violet', size: { w: 1, h: 1 }, defaultRange: '12m', options: OPT_STD,
    description: 'Average days from a deal being created to being won.',
    definition: 'For deals won in the period: days between the created date and the close date (or the date they entered Won), averaged; the median is shown too.',
    compute: M.salesCycle,
    sample: { kind: 'stat', value: 23.4, fmt: { kind: 'days' }, caption: 'Average sales cycle · last 12 months', extra: [{ label: 'Median', value: '19 d' }, { label: 'Deals won', value: '41' }] },
  },

  // ---- Financial ----
  {
    key: 'fin_revenue_trend', title: 'Revenue trend', section: 'Financial', tone: 'lime', size: { w: 2, h: 2 }, defaultRange: '12m', options: OPT_STD,
    description: 'Won deal value per period, and collected payments when you track payments.',
    definition: 'Per period: sum of won deal amounts by close date. With a Payments module: payments with a paid / succeeded status, by payment date (or created date).',
    compute: M.revenueTrend,
    sample: { kind: 'series', labels: MONTHS, series: [{ name: 'Won deals', values: grow(12, 6000, 900, 1500), color: M.PALETTE[0] }], fmt: usd, chart: 'area', caption: 'Last 12 months', headline: { label: 'Won deals', value: '$131.4K' } },
  },
  {
    key: 'fin_invoices', title: 'Invoices by status', section: 'Financial', tone: 'pink', size: { w: 2, h: 2 }, defaultRange: 'all', options: OPT_STD,
    description: 'Invoice amounts per status and the outstanding balance.',
    definition: 'Invoices created in the period, summed by amount (or counted) per status. Outstanding = invoices not in a Paid status. Overdue = status Overdue, or past their due date and unpaid.',
    compute: M.invoicesStatus,
    sample: { kind: 'bars', items: [{ name: 'Paid', value: 42800 }, { name: 'Unpaid', value: 9600 }, { name: 'Pending', value: 6100 }, { name: 'Overdue', value: 3400 }], fmt: usd, caption: '74 invoices · 5 overdue', headline: { label: 'Outstanding', value: '$19,100' } },
  },
  {
    key: 'fin_payments', title: 'Payments collected', section: 'Financial', tone: 'green', size: { w: 2, h: 1 }, defaultRange: '6m', options: OPT_STD,
    description: 'Money collected per period, with failed or refunded payments counted.',
    definition: 'Payments with a paid / succeeded / completed status, summed by amount per period (payment date, else created date). Failed = declined, failed, refunded or cancelled.',
    compute: M.paymentsCollected,
    sample: { kind: 'series', labels: MONTHS.slice(6), series: [{ name: 'Collected', values: [8200, 9100, 7600, 10400, 11800, 12600], color: M.PALETTE[3] }], fmt: usd, chart: 'bar', caption: '3 failed or refunded', headline: { label: 'Collected · last 6 months', value: '$59.7K' } },
  },

  // ---- Communication ----
  {
    key: 'comm_channels', title: 'Conversations by channel', section: 'Communication', tone: 'violet', size: { w: 2, h: 2 }, defaultRange: '30d', options: { ...OPT_STD, chart: ['bar', 'donut'] },
    description: 'Calls, emails, meetings, messages and notes logged, per channel.',
    definition: 'Records created in the period in communication modules (Activities, Emails, Calls, Meetings, Messages…), grouped by their type field, or by module when there is none.',
    compute: M.commChannels,
    sample: { kind: 'bars', items: [{ name: 'Email', value: 86 }, { name: 'Call', value: 41 }, { name: 'Meeting', value: 23 }, { name: 'Note', value: 17 }, { name: 'WhatsApp', value: 12 }], fmt: n, caption: 'Last 30 days', headline: { label: 'Conversations', value: '179' } },
  },
  {
    key: 'comm_volume', title: 'Communication volume', section: 'Communication', tone: 'blue', size: { w: 2, h: 1 }, defaultRange: '90d', options: OPT_STD,
    description: 'Conversations logged per period, stacked by module.',
    definition: 'Records created per period in each communication module (up to four), stacked.',
    compute: M.commVolume,
    sample: { kind: 'series', labels: grow(13, 1, 1, 0).map((i) => `W${i}`), series: [{ name: 'Activities', values: grow(13, 10, 0.6, 4), color: M.PALETTE[0] }], fmt: n, chart: 'bar', stacked: true, caption: 'Last 90 days', headline: { label: 'Logged', value: '186' } },
  },

  // ---- Support ----
  {
    key: 'support_tickets', title: 'Tickets by status', section: 'Support', tone: 'copper', size: { w: 2, h: 2 }, defaultRange: 'all', options: { ...OPT_STD, chart: ['bar', 'donut'] },
    description: 'Support tickets per status and how many are open.',
    definition: 'Tickets created in the period, counted per status. Open = any status other than Resolved / Closed / Done / Solved.',
    compute: M.ticketsStatus,
    sample: { kind: 'bars', items: [{ name: 'Open', value: 12 }, { name: 'Pending', value: 7 }, { name: 'In Progress', value: 9 }, { name: 'Resolved', value: 64 }], fmt: n, caption: '92 tickets', headline: { label: 'Open', value: '28' } },
  },
  {
    key: 'support_resolution', title: 'Resolution time', section: 'Support', tone: 'graph', size: { w: 1, h: 1 }, defaultRange: '30d', options: OPT_STD,
    description: 'Average time to resolve a ticket, with open and urgent counts.',
    definition: 'Tickets resolved in the period: days from created to entering a resolved status (or last update), averaged. Urgent open = open tickets with High / Urgent / Critical priority.',
    compute: M.ticketResolution,
    sample: { kind: 'stat', value: 1.8, fmt: { kind: 'days' }, caption: 'Average resolution · last 30 days', extra: [{ label: 'Resolved', value: '41' }, { label: 'Open', value: '28' }, { label: 'Urgent open', value: '3' }] },
  },

  // ---- Automation ----
  {
    key: 'auto_runs', title: 'Automation runs', section: 'Automation', tone: 'green', size: { w: 2, h: 2 }, defaultRange: '30d', options: { range: true },
    description: 'Workflow runs per period, succeeded vs failed, with the success rate.',
    definition: 'Entries in the automation run log per period. Success rate = succeeded ÷ (succeeded + failed); skipped runs are not counted.',
    compute: M.automationRuns,
    sample: { kind: 'series', labels: grow(30, 1, 1, 0).map((i) => `D${i}`), series: [{ name: 'Succeeded', values: grow(30, 8, 0.2, 4), color: M.PALETTE[4] }, { name: 'Failed', values: grow(30, 1, 0, 1).map((x) => Math.max(0, x)), color: M.PALETTE[2] }], fmt: n, chart: 'bar', stacked: true, caption: '412 runs', headline: { label: 'Success rate', value: '94%' } },
  },
  {
    key: 'auto_workflows', title: 'Busiest workflows', section: 'Automation', tone: 'violet', size: { w: 2, h: 2 }, defaultRange: '30d', options: { range: true },
    description: 'Runs per workflow and how many workflows are switched on.',
    definition: 'Automation runs in the period per workflow (top eight). Active = workflows that are enabled, out of all workflows.',
    compute: M.automationWorkflows,
    sample: { kind: 'bars', items: [{ name: 'New lead → task', value: 142 }, { name: 'Deal won → invoice', value: 61 }, { name: 'Overdue reminder', value: 38 }], fmt: n, caption: 'Runs per workflow', headline: { label: 'Active workflows', value: '6 / 8' } },
  },

  // ---- Custom reports ----
  {
    key: 'custom_report', title: 'Custom report', section: 'Custom reports', tone: 'graph', size: { w: 2, h: 2 }, defaultRange: '12m', options: { range: true, scope: true, modules: 'one', field: true, groupBy: true, chart: ['bar', 'line', 'donut'] },
    description: 'Build your own: any module, count or sum of a field, grouped by a choice field or over time.',
    definition: 'Records of the chosen module created in the period: counted (or the chosen number field summed), grouped by the chosen choice field, or per period by created date / a chosen date field.',
    compute: M.customReport,
    sample: { kind: 'bars', items: [{ name: 'Technology', value: 41 }, { name: 'Finance', value: 27 }, { name: 'Healthcare', value: 19 }, { name: 'Retail', value: 12 }], fmt: n, caption: 'Records by Industry', headline: { label: 'Companies', value: '99' } },
  },
  {
    key: 'compare_modules', title: 'Cross-module comparison', section: 'Custom reports', tone: 'blue', size: { w: 2, h: 2 }, defaultRange: '12m', options: { range: true, scope: true, modules: 'many', chart: ['line', 'bar'] },
    description: 'New records per period for up to four modules side by side.',
    definition: 'Records created per period in each chosen module (or your three largest modules when none are chosen).',
    compute: M.compareModules,
    sample: { kind: 'series', labels: MONTHS, series: [{ name: 'Contacts', values: grow(12, 20, 3, 5), color: M.PALETTE[0] }, { name: 'Deals', values: grow(12, 8, 1.5, 3), color: M.PALETTE[1] }, { name: 'Companies', values: grow(12, 4, 0.8, 2), color: M.PALETTE[2] }], fmt: n, chart: 'line', caption: 'New records · last 12 months' },
  },
]

export const advancedWidget = (key: string | undefined): AdvancedWidgetDef | undefined => ADVANCED_WIDGETS.find((w) => w.key === key)

/** a dashboard widget for a catalog entry, at its default size; addWidget places it last */
export function newAdvancedWidget(def: AdvancedWidgetDef, id = uid('w')): DashboardWidgetShape {
  return {
    id,
    type: 'advanced',
    title: def.title,
    enabled: true,
    layout: { ...def.size, order: 1000 },
    advanced: { key: def.key, ...(def.defaultRange ? { range: def.defaultRange } : {}) },
  }
}

/** runs a widget's metric; a widget whose key no longer exists, or whose metric throws, explains itself instead of breaking the page */
export function computeAdvanced(input: AnalyticsInput, cfg: AdvancedWidgetConfig | undefined): AdvData {
  const def = advancedWidget(cfg?.key)
  if (!def || !cfg) return { kind: 'missing', message: 'This analytics widget is not available any more. Remove it or pick another one.' }
  try {
    return def.compute(input, { ...cfg, range: cfg.range ?? def.defaultRange })
  } catch (e) {
    return { kind: 'missing', message: e instanceof Error ? e.message : 'This widget could not be computed.' }
  }
}
