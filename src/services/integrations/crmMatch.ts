import type { CrmRecord, Field, Module, User } from '#/types'
import { normalizeEmail, normalizePhone, type TemplateVars } from '#/lib/integrations/templating'
import { makeCtx, recordTitle, toIds } from '#/utils/records'

/**
 * Pure helpers that connect messages and tickets to CRM records. CRM records live in the browser, so matching (by email, phone,
 * company name or email domain) happens here and the server only stores the resulting record id + label.
 */
export type CrmKind = 'contact' | 'company' | 'deal'

const KIND_RE: Record<CrmKind, RegExp> = {
  contact: /\b(contacts?|people|persons?|leads?|customers?|clients?|members?|students?|patients?|candidates?)\b/i,
  company: /\b(compan(y|ies)|accounts?|organi[sz]ations?|business(es)?|firms?|clients? companies)\b/i,
  deal: /\b(deals?|opportunit(y|ies)|pipelines?|sales?)\b/i,
}

const live = (m: Module) => !m.archived && !m.system

/** The workspace's contacts / companies / deals module, recognised by name (contacts also need an email or phone field). */
export function findModuleByKind(modules: Module[], kind: CrmKind, workspaceId?: string): Module | undefined {
  const pool = modules.filter((m) => live(m) && (!workspaceId || m.workspaceId === workspaceId))
  const named = pool.filter((m) => KIND_RE[kind].test(`${m.name} ${m.singularName ?? ''}`))
  if (kind === 'contact') return named.find((m) => emailField(m) || phoneField(m)) ?? pool.find((m) => emailField(m) && !KIND_RE.company.test(m.name) && !KIND_RE.deal.test(m.name))
  return named[0]
}

export const emailField = (m: Module): Field | undefined => m.fields.find((f) => f.type === 'email')
export const phoneField = (m: Module): Field | undefined => m.fields.find((f) => f.type === 'phone')
export const userField = (m: Module): Field | undefined => m.fields.find((f) => f.type === 'user')
export const relationTo = (m: Module, target: Module | undefined): Field | undefined => (target ? m.fields.find((f) => f.type === 'relationship' && f.relation?.moduleId === target.id) : undefined)

export const recordEmail = (m: Module, r: CrmRecord) => {
  for (const f of m.fields) if (f.type === 'email') {
    const e = normalizeEmail(r.data[f.id])
    if (e) return e
  }
  return ''
}
export const recordPhone = (m: Module, r: CrmRecord) => {
  for (const f of m.fields) if (f.type === 'phone') {
    const p = normalizePhone(r.data[f.id])
    if (p) return p
  }
  return ''
}

const alive = (r: CrmRecord) => !r.deletedAt && !r.archived

/** An existing record in `m` with the same email (first) or phone. Used to dedupe form submissions and to link messages. */
export function findByEmailOrPhone(m: Module, records: CrmRecord[], q: { email?: string; phone?: string }): CrmRecord | undefined {
  const email = normalizeEmail(q.email)
  const phone = normalizePhone(q.phone)
  const pool = records.filter((r) => r.moduleId === m.id && alive(r))
  if (email) {
    const hit = pool.find((r) => recordEmail(m, r) === email)
    if (hit) return hit
  }
  if (phone) {
    // compare the last 9 digits too, so "+44 7700 900123" matches a stored "07700 900123"
    const tail = phone.slice(-9)
    return pool.find((r) => {
      const p = recordPhone(m, r)
      return p === phone || (p.length >= 9 && p.slice(-9) === tail)
    })
  }
  return undefined
}

const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'live.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.de', 'yandex.com', 'mail.com'])
export const emailDomain = (email: string) => {
  const d = normalizeEmail(email).split('@')[1] ?? ''
  return d && !FREE_MAIL.has(d) ? d : ''
}

/** A company record by exact (case-insensitive) name, or whose website / email field has the given domain. */
export function findCompany(company: Module, records: CrmRecord[], q: { name?: string; domain?: string }, modules: Module[], users: User[]): CrmRecord | undefined {
  const pool = records.filter((r) => r.moduleId === company.id && alive(r))
  const ctx = makeCtx(modules, records, users)
  const name = (q.name ?? '').trim().toLowerCase()
  if (name) {
    const hit = pool.find((r) => recordTitle(company, r, ctx).trim().toLowerCase() === name)
    if (hit) return hit
  }
  const domain = (q.domain ?? '').toLowerCase()
  if (!domain) return undefined
  return pool.find((r) =>
    company.fields.some((f) => {
      const v = String(r.data[f.id] ?? '').toLowerCase()
      if (!v) return false
      if (f.type === 'website') return v.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0] === domain
      if (f.type === 'email') return v.endsWith(`@${domain}`)
      return false
    }),
  )
}

/** Title of the first record linked through a relationship field to `target`. */
function linkedTitle(m: Module, r: CrmRecord, target: Module | undefined, modules: Module[], records: CrmRecord[], users: User[]): string {
  const f = relationTo(m, target)
  if (!f || !target) return ''
  const id = toIds(r.data[f.id])[0]
  const rec = id ? records.find((x) => x.id === id) : undefined
  return rec ? recordTitle(target, rec, makeCtx(modules, records, users)) : ''
}

/** Values for {{contact_name}}, {{company}}, {{email}}, {{deal}}, {{assigned_member}}, ... from one record. */
export function varsForRecord(m: Module, r: CrmRecord, modules: Module[], records: CrmRecord[], users: User[]): TemplateVars {
  const ctx = makeCtx(modules, records, users)
  const title = recordTitle(m, r, ctx)
  const company = findModuleByKind(modules, 'company', m.workspaceId)
  const deal = findModuleByKind(modules, 'deal', m.workspaceId)
  const textCompany = m.fields.find((f) => (f.type === 'shortText' || f.type === 'dropdown') && /compan|organi[sz]ation|business/i.test(f.label))
  const uf = userField(m)
  const assignee = uf ? users.find((u) => u.id === toIds(r.data[uf.id])[0] || u.id === r.data[uf.id]) : undefined
  const phone = recordPhone(m, r)
  const isCompany = company?.id === m.id
  const isDeal = deal?.id === m.id
  const vars: TemplateVars = {
    contact_name: isCompany || isDeal ? '' : title,
    first_name: isCompany || isDeal ? '' : (title.split(/\s+/)[0] ?? ''),
    company: isCompany ? title : linkedTitle(m, r, company, modules, records, users) || (textCompany ? String(r.data[textCompany.id] ?? '') : ''),
    email: recordEmail(m, r),
    phone: phone ? `+${phone}` : '',
    deal: isDeal ? title : linkedTitle(m, r, deal, modules, records, users),
    assigned_member: assignee?.name ?? '',
    module: m.singularName ?? m.name,
    record_title: title,
  }
  for (const f of m.fields) {
    const v = r.data[f.id]
    if (typeof v === 'string' || typeof v === 'number') vars[`field:${f.name}`] = String(v)
  }
  return vars
}

/** Contact (and its company) for an email or phone, across the workspace's contact module. */
export function matchContact(modules: Module[], records: CrmRecord[], users: User[], q: { email?: string | null; phone?: string | null; workspaceId?: string }) {
  const contact = findModuleByKind(modules, 'contact', q.workspaceId)
  if (!contact) return null
  const rec = findByEmailOrPhone(contact, records, { email: q.email ?? undefined, phone: q.phone ?? undefined })
  if (!rec) return null
  const ctx = makeCtx(modules, records, users)
  const company = findModuleByKind(modules, 'company', contact.workspaceId)
  const cf = relationTo(contact, company)
  const companyId = cf ? toIds(rec.data[cf.id])[0] : undefined
  const companyRec = companyId ? records.find((r) => r.id === companyId) : undefined
  return {
    contact: { id: rec.id, label: recordTitle(contact, rec, ctx), moduleId: contact.id },
    company: company && companyRec ? { id: companyRec.id, label: recordTitle(company, companyRec, ctx), moduleId: company.id } : null,
  }
}
