import { useState } from 'react'
import type { Form } from '#/types'
import { DYNAMIC_FIELDS } from '#/lib/integrations/templating'
import { useAllModules, useForms, useModules, usePerms, useUsers } from '#/hooks/useData'
import { DEFAULT_FORM_AUTOMATION, useFormAutomationStore, type FormAutomationConfig } from '#/services/integrations/formAutomation'
import { emailField, findModuleByKind, phoneField, relationTo } from '#/services/integrations/crmMatch'
import { toast } from '#/utils/toast'
import { Button } from '#/components/ui/Button'
import { Modal } from '#/components/ui/Modal'
import { Badge, Card, EmptyState, Notice } from '#/components/ui/misc'
import { Field, Input, NumberInput, Select, Switch, Textarea } from '#/components/ui/controls'
import { AppLink } from '#/components/layout/AppLink'

function ConfigDialog({ form, onClose }: { form: Form; onClose: () => void }) {
  const modules = useAllModules()
  const users = useUsers()
  const saved = useFormAutomationStore((s) => s.configs[form.id])
  const [c, setC] = useState<FormAutomationConfig>({ ...DEFAULT_FORM_AUTOMATION, ...(saved ?? {}) })
  const m = modules.find((x) => x.id === form.moduleId)
  if (!m) return null
  const company = findModuleByKind(modules, 'company', m.workspaceId)
  const deal = findModuleByKind(modules, 'deal', m.workspaceId)
  const canLinkCompany = !!company && company.id !== m.id && !!relationTo(m, company)
  const canDeal = !!deal && deal.id !== m.id
  const formFieldIds = new Set(form.sections.flatMap((s) => s.items.map((i) => i.fieldId)))
  const textFields = m.fields.filter((f) => formFieldIds.has(f.id) && (f.type === 'shortText' || f.type === 'dropdown'))
  const set = (p: Partial<FormAutomationConfig>) => setC({ ...c, ...p })
  const save = () => {
    useFormAutomationStore.getState().setConfig(form.id, c)
    toast.success('Form automation saved')
    onClose()
  }
  return (
    <Modal open onClose={onClose} size="lg" title={`Automation for “${form.name}”`} description={`Submissions are saved to ${m.name}.`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}>Save</Button></>}>
      <div className="space-y-5">
        <Switch checked={c.enabled} onChange={(v) => set({ enabled: v })} label="Run this automation on every submission" />
        <section className="space-y-3">
          <h3 className="section-label">Avoid duplicates</h3>
          <Field label="Match an existing record by" hint={emailField(m) || phoneField(m) ? 'A match is updated with the new answers instead of creating a second record.' : `${m.name} has no email or phone field, so submissions cannot be matched.`}>
            <Select value={c.dedupe} onChange={(e) => set({ dedupe: e.target.value as FormAutomationConfig['dedupe'] })} items={[{ value: 'email_phone', label: 'Email, then phone' }, { value: 'email', label: 'Email only' }, { value: 'off', label: 'Do not match (always create)' }]} />
          </Field>
        </section>
        <section className="space-y-3">
          <h3 className="section-label">Company and deal</h3>
          {canLinkCompany ? (
            <>
              <Switch checked={c.linkCompany} onChange={(v) => set({ linkCompany: v })} label={`Link to a ${company!.singularName ?? 'company'} (by name, or by email domain)`} />
              {c.linkCompany && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Company name comes from"><Select value={c.companyFieldId ?? ''} onChange={(e) => set({ companyFieldId: e.target.value || undefined })} items={[{ value: '', label: 'Email domain only' }, ...textFields.map((f) => ({ value: f.id, label: f.label }))]} /></Field>
                  <div className="pt-6"><Switch checked={c.createCompany} onChange={(v) => set({ createCompany: v })} label="Create the company when it does not exist" /></div>
                </div>
              )}
            </>
          ) : <p className="text-xs text-muted">{company ? `${m.name} has no relationship field to ${company.name}, so submissions cannot be linked to a company.` : 'No companies module was found in this workspace.'}</p>}
          {canDeal ? <Switch checked={c.createDeal} onChange={(v) => set({ createDeal: v })} label={`Create a ${deal!.singularName ?? 'deal'} linked to the submission`} /> : <p className="text-xs text-muted">No deals module was found in this workspace.</p>}
        </section>
        <section className="space-y-3">
          <h3 className="section-label">Follow-up task</h3>
          <Switch checked={c.createTask} onChange={(v) => set({ createTask: v })} label="Create a follow-up task" />
          {c.createTask && (
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Task title" className="sm:col-span-3"><Input value={c.taskTitle} onChange={(e) => set({ taskTitle: e.target.value })} /></Field>
              <Field label="Due in (days)"><NumberInput value={c.taskDueDays} min={0} max={365} onChange={(v) => set({ taskDueDays: typeof v === 'number' ? v : 0 })} /></Field>
              <Field label="Assign to" className="sm:col-span-2"><Select value={c.taskAssigneeId ?? ''} onChange={(e) => set({ taskAssigneeId: e.target.value || undefined })} items={[{ value: '', label: 'Nobody' }, ...users.map((u) => ({ value: u.id, label: u.name }))]} /></Field>
            </div>
          )}
        </section>
        <section className="space-y-3">
          <h3 className="section-label">Confirmation email</h3>
          <Switch checked={c.sendConfirmation} onChange={(v) => set({ sendConfirmation: v })} label="Email a confirmation to the person who submitted" />
          {c.sendConfirmation && (
            <>
              {!emailField(m) && <Notice tone="warning">{m.name} has no email field, so there is no address to send the confirmation to.</Notice>}
              <Field label="Subject"><Input value={c.confirmationSubject} onChange={(e) => set({ confirmationSubject: e.target.value })} /></Field>
              <Field label="Message"><Textarea rows={6} value={c.confirmationBody} onChange={(e) => set({ confirmationBody: e.target.value })} /></Field>
              <p className="text-xs text-muted">Dynamic fields: {DYNAMIC_FIELDS.map((f) => `{{${f.token}}}`).join(' ')}. Sent through the enabled email provider while you are signed in.</p>
            </>
          )}
          <p className="text-xs text-muted">WhatsApp replies to form submissions are set up separately under the WhatsApp tab (trigger “A form is submitted”).</p>
        </section>
      </div>
    </Modal>
  )
}

export function FormAutomationPanel() {
  const forms = useForms()
  const modules = useModules({ includeSystem: true })
  const configs = useFormAutomationStore((s) => s.configs)
  const log = useFormAutomationStore((s) => s.log)
  const can = usePerms().can('manageForms')
  const [open, setOpen] = useState<Form | null>(null)
  const ids = new Set(forms.map((f) => f.id))
  const history = log.filter((l) => ids.has(l.formId)).slice(0, 50)
  return (
    <div className="space-y-6">
      <p className="max-w-3xl text-[13px] text-muted">When someone submits a public form, Zedue can match the person to an existing record instead of creating a duplicate, link their company and deal, create a follow-up task and email a confirmation. Every submission is kept in the history below.</p>
      {forms.length === 0 ? <EmptyState icon="FormInput" title="No forms yet" description="Create a form first, then come back to automate what happens when it is submitted." action={<AppLink to="/forms" className="text-[13px] font-medium text-link hover:underline">Create a form</AppLink>} /> : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {forms.map((f) => {
            const c = configs[f.id]
            const m = modules.find((x) => x.id === f.moduleId)
            return (
              <Card key={f.id} className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0"><div className="truncate text-[14px] font-semibold">{f.name}</div><div className="text-xs text-muted">{m?.name ?? 'Removed module'}{f.public.enabled ? ' · public' : ' · not public'}</div></div>
                  <Badge color={c?.enabled ? '#34a853' : undefined}>{c?.enabled ? 'On' : 'Off'}</Badge>
                </div>
                {c?.enabled && <p className="mt-2 text-xs text-muted">{[c.dedupe !== 'off' && 'dedupe', c.linkCompany && 'company', c.createDeal && 'deal', c.createTask && 'task', c.sendConfirmation && 'confirmation email'].filter(Boolean).join(' · ')}</p>}
                {can && <Button size="xs" className="mt-3" icon="Settings2" onClick={() => setOpen(f)}>Configure</Button>}
              </Card>
            )
          })}
        </div>
      )}
      <section>
        <h3 className="section-label mb-2">Submission history</h3>
        {history.length === 0 ? <p className="text-[13px] text-muted">No automated submissions yet.</p> : (
          <div className="overflow-x-auto rounded-xl border border-line">
            <table className="w-full text-[13px]">
              <tbody>
                {history.map((h) => (
                  <tr key={h.id} className="border-b border-line last:border-0">
                    <td className="whitespace-nowrap px-3 py-2 text-muted">{new Date(h.at).toLocaleString()}</td>
                    <td className="px-3 py-2">{forms.find((f) => f.id === h.formId)?.name}</td>
                    <td className="px-3 py-2"><Badge color={h.action === 'failed' ? '#ff5c8a' : h.action === 'updated' ? '#3ea1ff' : '#34a853'}>{h.action === 'updated' ? 'Matched + updated' : h.action}</Badge></td>
                    <td className="px-3 py-2 text-xs text-muted">Email: {h.email}{h.whatsappRules ? ` · ${h.whatsappRules} automation(s)` : ''}</td>
                    <td className="hidden px-3 py-2 text-xs text-muted lg:table-cell">{h.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {open && <ConfigDialog form={open} onClose={() => setOpen(null)} />}
    </div>
  )
}
