import { useRef, useState } from 'react'
import { DYNAMIC_FIELDS, renderTemplate } from '#/lib/integrations/templating'
import { errorMessage } from '#/lib/api'
import { Loadable, useApiData } from '#/lib/useApiData'
import { integrationsApi, type AutomationData, type AutomationRule, type MessageTemplate, type WaTemplate } from '#/services/integrations/client'
import { invalidateAutomationRules } from '#/services/integrations/automationRunner'
import { useForms, useModules, usePerms } from '#/hooks/useData'
import { confirmDialog, toast } from '#/utils/toast'
import { Button } from '#/components/ui/Button'
import { Modal } from '#/components/ui/Modal'
import { Badge, Card, EmptyState, Notice } from '#/components/ui/misc'
import { Field, Input, Select, Switch, Textarea } from '#/components/ui/controls'

type Channel = 'email' | 'whatsapp'
const TRIGGERS: Record<Channel, { value: AutomationRule['trigger']; label: string }[]> = {
  email: [
    { value: 'record.created', label: 'A record is created in a module' },
    { value: 'form.submitted', label: 'A form is submitted' },
    { value: 'email.inbound', label: 'An email arrives (auto-reply)' },
  ],
  whatsapp: [
    { value: 'record.created', label: 'A record is created in a module' },
    { value: 'form.submitted', label: 'A form is submitted' },
    { value: 'whatsapp.inbound', label: 'A WhatsApp message arrives (auto-reply)' },
  ],
}
const SAMPLE = { contact_name: 'Jamie Rivera', first_name: 'Jamie', company: 'Northwind Ltd', email: 'jamie@northwind.example', phone: '+44 7700 900123', deal: 'Northwind renewal', assigned_member: 'Alex Kim', module: 'Contact', record_title: 'Jamie Rivera' }
const fmt = (iso: string) => new Date(iso).toLocaleString()

function TokenChips({ onPick }: { onPick: (token: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {DYNAMIC_FIELDS.map((f) => (
        <button key={f.token} type="button" onClick={() => onPick(f.token)} className="rounded-md border border-line bg-subtle px-1.5 py-0.5 text-[11px] font-medium text-muted hover:text-fg">{`{{${f.token}}}`}</button>
      ))}
    </div>
  )
}

export function TemplateDialog({ channel, initial, waTemplates, onClose, onSaved, defaultModuleRef }: { channel: Channel; initial: MessageTemplate | null; waTemplates: WaTemplate[]; onClose: () => void; onSaved: () => void; defaultModuleRef?: string }) {
  const modules = useModules()
  const [t, setT] = useState({ name: initial?.name ?? '', moduleRef: initial?.module_ref ?? defaultModuleRef ?? '', subject: initial?.subject ?? '', body: initial?.body ?? '', waTemplateName: initial?.wa_template_name ?? '', waLanguage: initial?.wa_language ?? 'en_US', waParams: initial?.wa_params ?? [] })
  const [busy, setBusy] = useState(false)
  const bodyRef = useRef<HTMLTextAreaElement | null>(null)
  const insert = (token: string) => {
    const el = bodyRef.current
    const tag = `{{${token}}}`
    if (!el) return setT({ ...t, body: t.body + tag })
    const s = el.selectionStart ?? t.body.length
    setT({ ...t, body: t.body.slice(0, s) + tag + t.body.slice(el.selectionEnd ?? s) })
  }
  const approved = waTemplates.filter((w) => w.status === 'APPROVED')
  const chosen = approved.find((w) => w.name === t.waTemplateName && w.language === t.waLanguage)
  const paramCount = chosen ? Math.max(0, ...[...(chosen.components?.find((c) => c.type === 'BODY')?.text ?? '').matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]))) : 0
  const save = async () => {
    setBusy(true)
    try {
      await integrationsApi.saveTemplate({ id: initial?.id, channel, name: t.name, moduleRef: t.moduleRef || null, subject: channel === 'email' ? t.subject : null, body: t.body, waTemplateName: channel === 'whatsapp' ? t.waTemplateName || null : null, waLanguage: channel === 'whatsapp' ? t.waLanguage || null : null, waParams: channel === 'whatsapp' ? t.waParams.slice(0, paramCount || t.waParams.length) : [] })
      toast.success('Template saved')
      onSaved()
      onClose()
    } catch (e) {
      toast.error('Template not saved', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open onClose={onClose} size="lg" title={initial ? 'Edit template' : `New ${channel === 'email' ? 'email' : 'WhatsApp'} template`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy || !t.name.trim()} onClick={() => void save()}>Save</Button></>}>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" required><Input autoFocus value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} placeholder="e.g. Welcome new lead" /></Field>
          <Field label="Module" hint="Templates can be kept per module."><Select value={t.moduleRef} onChange={(e) => setT({ ...t, moduleRef: e.target.value })} items={[{ value: '', label: 'Any module' }, ...modules.map((m) => ({ value: m.id, label: m.name }))]} /></Field>
        </div>
        {channel === 'whatsapp' && (
          <Field label="Approved Meta template" hint="Needed to message people who have not written to you in the last 24 hours. Leave empty to send the free-form text below (auto-replies within 24 hours).">
            <Select value={chosen ? `${chosen.name}|${chosen.language}` : ''} onChange={(e) => { const [n, l] = e.target.value.split('|'); setT({ ...t, waTemplateName: n ?? '', waLanguage: l ?? 'en_US' }) }} items={[{ value: '', label: 'None: free-form message' }, ...approved.map((w) => ({ value: `${w.name}|${w.language}`, label: `${w.name} (${w.language})`, hint: w.category }))]} />
          </Field>
        )}
        {channel === 'whatsapp' && chosen && paramCount > 0 && (
          <div className="space-y-2">
            <p className="text-[13px]"><span className="font-medium">Template text:</span> <span className="text-muted">{chosen.components?.find((c) => c.type === 'BODY')?.text}</span></p>
            {Array.from({ length: paramCount }).map((_, i) => (
              <Field key={i} label={`Value for {{${i + 1}}}`}>
                <Select value={t.waParams[i] ?? ''} onChange={(e) => { const p = [...t.waParams]; p[i] = e.target.value; setT({ ...t, waParams: p }) }} items={[{ value: '', label: 'Choose a dynamic field' }, ...DYNAMIC_FIELDS.map((f) => ({ value: f.token, label: f.label }))]} />
              </Field>
            ))}
          </div>
        )}
        {channel === 'email' && <Field label="Subject" required><Input value={t.subject} onChange={(e) => setT({ ...t, subject: e.target.value })} placeholder="Thanks {{first_name}}!" /></Field>}
        {!(channel === 'whatsapp' && chosen) && (
          <Field label="Message">
            <Textarea ref={bodyRef} rows={7} value={t.body} onChange={(e) => setT({ ...t, body: e.target.value })} placeholder={'Hi {{first_name}},\n\nThanks for your interest in {{company}}…'} />
          </Field>
        )}
        {!(channel === 'whatsapp' && chosen) && <div><div className="mb-1 text-xs text-muted">Insert a dynamic field (use {'{{company|your company}}'} for a fallback)</div><TokenChips onPick={insert} /></div>}
        {!(channel === 'whatsapp' && chosen) && t.body && (
          <div className="rounded-lg border border-line bg-subtle p-3 text-[13px]">
            <div className="section-label mb-1">Preview with sample values</div>
            {channel === 'email' && <div className="mb-1 font-medium">{renderTemplate(t.subject, SAMPLE)}</div>}
            <div className="whitespace-pre-wrap text-muted">{renderTemplate(t.body, SAMPLE)}</div>
          </div>
        )}
      </div>
    </Modal>
  )
}

export function RuleDialog({ channel, initial, templates, onClose, onSaved, defaults }: { channel: Channel; initial: AutomationRule | null; templates: MessageTemplate[]; onClose: () => void; onSaved: () => void; defaults?: { moduleRef?: string; templateId?: string; name?: string } }) {
  const modules = useModules()
  const forms = useForms()
  const [r, setR] = useState({ name: initial?.name ?? defaults?.name ?? '', trigger: initial?.trigger ?? 'record.created', moduleRef: initial?.module_ref ?? defaults?.moduleRef ?? '', formRef: initial?.form_ref ?? '', templateId: initial?.template_id ?? defaults?.templateId ?? '', recipientField: initial?.recipient_field ?? '', once: String((initial?.conditions as { once?: string })?.once ?? 'day'), enabled: initial?.enabled ?? true })
  const [busy, setBusy] = useState(false)
  const mod = modules.find((m) => m.id === (r.trigger === 'form.submitted' ? forms.find((f) => f.id === r.formRef)?.moduleId ?? r.moduleRef : r.moduleRef))
  const recipientFields = (mod?.fields ?? []).filter((f) => (channel === 'email' ? f.type === 'email' : f.type === 'phone'))
  const inbound = r.trigger === 'email.inbound' || r.trigger === 'whatsapp.inbound'
  const save = async () => {
    setBusy(true)
    try {
      await integrationsApi.saveRule({ id: initial?.id, channel, name: r.name, trigger: r.trigger, moduleRef: inbound ? null : r.trigger === 'form.submitted' ? (forms.find((f) => f.id === r.formRef)?.moduleId ?? r.moduleRef) || null : r.moduleRef || null, formRef: r.trigger === 'form.submitted' ? r.formRef || null : null, templateId: r.templateId || null, recipientField: inbound ? null : r.recipientField || null, conditions: inbound ? { once: r.once } : {}, enabled: r.enabled })
      invalidateAutomationRules()
      toast.success('Automation saved')
      onSaved()
      onClose()
    } catch (e) {
      toast.error('Automation not saved', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const tpls = templates.filter((t) => t.channel === channel)
  return (
    <Modal open onClose={onClose} title={initial ? 'Edit automation' : `New ${channel === 'email' ? 'email' : 'WhatsApp'} automation`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy || !r.name.trim() || !r.templateId} onClick={() => void save()}>Save</Button></>}>
      <div className="space-y-4">
        <Field label="Name" required><Input autoFocus value={r.name} onChange={(e) => setR({ ...r, name: e.target.value })} placeholder="e.g. Welcome new contacts" /></Field>
        <Field label="When"><Select value={r.trigger} onChange={(e) => setR({ ...r, trigger: e.target.value as AutomationRule['trigger'] })} items={TRIGGERS[channel]} /></Field>
        {r.trigger === 'record.created' && <Field label="Module" required><Select value={r.moduleRef} onChange={(e) => setR({ ...r, moduleRef: e.target.value, recipientField: '' })} placeholder="Choose a module" items={modules.map((m) => ({ value: m.id, label: m.name }))} /></Field>}
        {r.trigger === 'form.submitted' && <Field label="Form" required><Select value={r.formRef} onChange={(e) => setR({ ...r, formRef: e.target.value, recipientField: '' })} placeholder="Choose a form" items={forms.map((f) => ({ value: f.id, label: f.name, hint: modules.find((m) => m.id === f.moduleId)?.name }))} /></Field>}
        {!inbound && mod && (
          <Field label={channel === 'email' ? 'Send to (email field)' : 'Send to (phone field)'} hint={recipientFields.length ? undefined : `${mod.name} has no ${channel === 'email' ? 'email' : 'phone'} field, so nothing can be sent.`}>
            <Select value={r.recipientField} onChange={(e) => setR({ ...r, recipientField: e.target.value })} items={[{ value: '', label: `First ${channel === 'email' ? 'email' : 'phone'} field` }, ...recipientFields.map((f) => ({ value: f.id, label: f.label }))]} />
          </Field>
        )}
        {inbound && <Field label="Reply"><Select value={r.once} onChange={(e) => setR({ ...r, once: e.target.value })} items={channel === 'email' ? [{ value: 'day', label: 'At most once per sender per day' }, { value: 'sender', label: 'Only to the first email from each sender' }] : [{ value: 'day', label: 'At most once per contact per day' }, { value: 'conversation', label: 'Only to the first message of a conversation' }]} /></Field>}
        <Field label="Template" required hint={tpls.length ? undefined : 'Create a template first.'}><Select value={r.templateId} onChange={(e) => setR({ ...r, templateId: e.target.value })} placeholder="Choose a template" items={tpls.map((t) => ({ value: t.id, label: t.name }))} /></Field>
        <Switch checked={r.enabled} onChange={(v) => setR({ ...r, enabled: v })} label="Enabled" />
        <p className="text-xs text-muted">Each automation sends at most once per record (or per sender and day for auto-replies). Records created in bulk, such as imports, are never auto-messaged.</p>
      </div>
    </Modal>
  )
}

export function AutomationPanel({ channel, waTemplates = [] }: { channel: Channel; waTemplates?: WaTemplate[] }) {
  const q = useApiData<AutomationData>('/api/integrations/automation')
  const modules = useModules()
  const forms = useForms()
  const can = usePerms().can('manageWorkflows')
  const [tpl, setTpl] = useState<MessageTemplate | 'new' | null>(null)
  const [rule, setRule] = useState<AutomationRule | 'new' | null>(null)
  return (
    <Loadable q={q}>
      {(d) => {
        const templates = d.templates.filter((t) => t.channel === channel)
        const rules = d.rules.filter((r) => r.channel === channel)
        const runs = d.runs.filter((r) => r.channel === channel).slice(0, 30)
        const active = d.active[channel]
        const where = (r: AutomationRule) => (r.trigger === 'form.submitted' ? `Form: ${forms.find((f) => f.id === r.form_ref)?.name ?? modules.find((m) => m.id === r.module_ref)?.name ?? 'removed form'}` : r.module_ref ? `Module: ${modules.find((m) => m.id === r.module_ref)?.name ?? 'removed module'}` : TRIGGERS[channel].find((t) => t.value === r.trigger)?.label)
        const toggle = async (r: AutomationRule) => {
          try {
            await integrationsApi.saveRule({ id: r.id, channel: r.channel, name: r.name, trigger: r.trigger, moduleRef: r.module_ref, formRef: r.form_ref, templateId: r.template_id, recipientField: r.recipient_field, conditions: r.conditions, enabled: !r.enabled })
            invalidateAutomationRules()
            q.reload()
          } catch (e) {
            toast.error('Not saved', errorMessage(e))
          }
        }
        return (
          <div className="space-y-6">
            {!active && <Notice tone="warning">{channel === 'whatsapp' ? <><strong>WhatsApp automations are inactive.</strong> They start working once WhatsApp is connected; until then nothing is sent.</> : <><strong>Email automations are inactive.</strong> Enable an email provider under Connectors to start sending.</>}</Notice>}
            <section>
              <div className="mb-2.5 flex items-center justify-between gap-2"><h3 className="section-label">Automations</h3>{can && <Button size="xs" variant="primary" icon="Plus" onClick={() => setRule('new')}>New automation</Button>}</div>
              {rules.length === 0 ? <EmptyState icon="Zap" title="No automations yet" description={channel === 'email' ? 'Send an auto-reply when a record is created, a form is submitted or an email arrives.' : 'Send a WhatsApp message when a record is created, a form is submitted or a message arrives.'} /> : (
                <div className="grid gap-2 md:grid-cols-2">
                  {rules.map((r) => (
                    <Card key={r.id} className="p-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0"><div className="truncate text-[13px] font-semibold">{r.name}</div><div className="truncate text-xs text-muted">{where(r)} · {d.templates.find((t) => t.id === r.template_id)?.name ?? 'no template'}</div></div>
                        <Badge color={r.enabled && active ? '#34a853' : undefined}>{!r.enabled ? 'Off' : active ? 'On' : 'Waiting'}</Badge>
                      </div>
                      {can && <div className="mt-2.5 flex gap-1.5"><Button size="xs" onClick={() => setRule(r)}>Edit</Button><Button size="xs" onClick={() => void toggle(r)}>{r.enabled ? 'Turn off' : 'Turn on'}</Button><Button size="xs" variant="ghost" onClick={async () => { if (await confirmDialog({ title: `Delete “${r.name}”?`, confirmLabel: 'Delete', danger: true, message: 'Its send history is kept.' })) { await integrationsApi.deleteRule(r.id).catch((e) => toast.error('Not deleted', errorMessage(e))); invalidateAutomationRules(); q.reload() } }}>Delete</Button></div>}
                    </Card>
                  ))}
                </div>
              )}
            </section>
            <section>
              <div className="mb-2.5 flex items-center justify-between gap-2"><h3 className="section-label">Templates</h3>{can && <Button size="xs" icon="Plus" onClick={() => setTpl('new')}>New template</Button>}</div>
              {templates.length === 0 ? <p className="text-[13px] text-muted">No templates yet.</p> : (
                <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                  {templates.map((t) => (
                    <Card key={t.id} className="p-3.5" onClick={can ? () => setTpl(t) : undefined}>
                      <div className="flex items-center justify-between gap-2"><div className="truncate text-[13px] font-semibold">{t.name}</div>{t.wa_template_name && <Badge>Meta: {t.wa_template_name}</Badge>}</div>
                      <div className="mt-0.5 truncate text-xs text-muted">{t.module_ref ? modules.find((m) => m.id === t.module_ref)?.name ?? 'removed module' : 'Any module'}{t.subject ? ` · ${t.subject}` : ''}</div>
                      <p className="mt-1.5 line-clamp-2 text-xs text-muted-2">{t.body}</p>
                      {can && <button type="button" className="mt-2 text-xs font-medium text-danger hover:underline" onClick={async (e) => { e.stopPropagation(); if (await confirmDialog({ title: `Delete template “${t.name}”?`, danger: true, confirmLabel: 'Delete', message: 'Automations using it stop sending until you choose another template.' })) { await integrationsApi.deleteTemplate(t.id).catch((er) => toast.error('Not deleted', errorMessage(er))); q.reload() } }}>Delete</button>}
                    </Card>
                  ))}
                </div>
              )}
            </section>
            <section>
              <h3 className="section-label mb-2">Recent sends</h3>
              {runs.length === 0 ? <p className="text-[13px] text-muted">Nothing has been sent by an automation yet.</p> : (
                <div className="overflow-hidden rounded-xl border border-line">
                  <table className="w-full text-[13px]">
                    <tbody>
                      {runs.map((r) => (
                        <tr key={r.id} className="border-b border-line last:border-0">
                          <td className="px-3 py-2 text-muted whitespace-nowrap">{fmt(r.created_at)}</td>
                          <td className="px-3 py-2">{d.rules.find((x) => x.id === r.rule_id)?.name ?? 'Deleted automation'}</td>
                          <td className="px-3 py-2 text-muted">{r.recipient}</td>
                          <td className="px-3 py-2"><Badge color={r.status === 'sent' ? '#34a853' : r.status === 'failed' ? '#ff5c8a' : undefined}>{r.status}</Badge></td>
                          <td className="hidden px-3 py-2 text-xs text-muted md:table-cell">{r.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
            {tpl && <TemplateDialog channel={channel} initial={tpl === 'new' ? null : tpl} waTemplates={waTemplates} onClose={() => setTpl(null)} onSaved={q.reload} />}
            {rule && <RuleDialog channel={channel} initial={rule === 'new' ? null : rule} templates={d.templates} onClose={() => setRule(null)} onSaved={q.reload} />}
          </div>
        )
      }}
    </Loadable>
  )
}
