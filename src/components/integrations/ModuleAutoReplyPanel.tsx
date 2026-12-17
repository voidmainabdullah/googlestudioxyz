import { useEffect, useState } from 'react'
import { errorMessage } from '#/lib/api'
import { Loadable, useApiData } from '#/lib/useApiData'
import { integrationsApi, type AutomationData, type AutomationRule, type MessageTemplate, type WaTemplate } from '#/services/integrations/client'
import { invalidateAutomationRules } from '#/services/integrations/automationRunner'
import { useModules, usePerms } from '#/hooks/useData'
import { confirmDialog, toast } from '#/utils/toast'
import { Button } from '#/components/ui/Button'
import { Badge, Card, EmptyState, Notice } from '#/components/ui/misc'
import { Field, Select, Switch } from '#/components/ui/controls'
import { Icon } from '#/components/ui/Icon'
import { RuleDialog, TemplateDialog } from './AutomationPanel'

type Channel = 'email' | 'whatsapp'
const CHANNEL_LABEL: Record<Channel, string> = { email: 'Email', whatsapp: 'WhatsApp' }

/**
 * Auto-replies per module: the templates kept for one module and the "record created" automations that send them, side by side
 * for email and WhatsApp. Uses the same templates and rules as the channel tabs, filtered to the chosen module.
 */
export function ModuleAutoReplyPanel() {
  const modules = useModules()
  const q = useApiData<AutomationData>('/api/integrations/automation')
  const can = usePerms().can('manageWorkflows')
  const [moduleId, setModuleId] = useState('')
  const [waTemplates, setWaTemplates] = useState<WaTemplate[]>([])
  const [tpl, setTpl] = useState<{ channel: Channel; t: MessageTemplate | null } | null>(null)
  const [rule, setRule] = useState<{ channel: Channel; r: AutomationRule | null; templateId?: string } | null>(null)

  useEffect(() => {
    if (!moduleId && modules[0]) setModuleId(modules[0].id)
  }, [modules, moduleId])
  useEffect(() => {
    integrationsApi.whatsappTemplates().then((r) => setWaTemplates(r.templates)).catch(() => setWaTemplates([]))
  }, [])

  const mod = modules.find((m) => m.id === moduleId)
  if (!modules.length) return <EmptyState icon="Boxes" title="No modules yet" description="Create a module first; auto-replies are kept per module." />

  return (
    <div className="space-y-5">
      <p className="max-w-3xl text-[13px] text-muted">Write the message a new record in a module receives automatically. Each module can have its own email and WhatsApp template; an automation sends it when a record is created (manually, from a form or from an integration). Imports never trigger auto-replies.</p>
      <Field label="Module" className="max-w-sm">
        <Select value={moduleId} onChange={(e) => setModuleId(e.target.value)} items={modules.map((m) => ({ value: m.id, label: m.name }))} />
      </Field>
      <Loadable q={q}>
        {(d) => (
          <div className="grid gap-4 lg:grid-cols-2">
            {(['email', 'whatsapp'] as Channel[]).map((channel) => {
              const templates = d.templates.filter((t) => t.channel === channel && t.module_ref === moduleId)
              const rules = d.rules.filter((r) => r.channel === channel && r.trigger === 'record.created' && r.module_ref === moduleId)
              const toggle = async (r: AutomationRule) => {
                try {
                  await integrationsApi.saveRule({ id: r.id, channel: r.channel, name: r.name, trigger: r.trigger, moduleRef: r.module_ref, formRef: r.form_ref, templateId: r.template_id, recipientField: r.recipient_field, conditions: r.conditions, enabled: !r.enabled })
                  invalidateAutomationRules()
                  q.reload()
                } catch (e) {
                  toast.error('Not saved', errorMessage(e))
                }
              }
              const remove = async (t: MessageTemplate) => {
                if (!(await confirmDialog({ title: `Delete “${t.name}”?`, message: 'Automations using this template stop sending.', confirmLabel: 'Delete', danger: true }))) return
                try {
                  await integrationsApi.deleteTemplate(t.id)
                  q.reload()
                } catch (e) {
                  toast.error('Not deleted', errorMessage(e))
                }
              }
              return (
                <Card key={channel} className="p-4">
                  <div className="mb-3 flex items-center gap-2">
                    <Icon name={channel === 'email' ? 'Mail' : 'MessageSquare'} size={16} />
                    <h3 className="text-[14px] font-medium">{CHANNEL_LABEL[channel]} auto-reply</h3>
                    {!d.active[channel] && <Badge color="#ffa800">Not connected</Badge>}
                  </div>
                  {!d.active[channel] && <div className="mb-3"><Notice tone="warning">Connect {channel === 'email' ? 'an email provider' : 'WhatsApp'} on the {CHANNEL_LABEL[channel]} tab. Templates can be prepared now; nothing is sent until it is connected.</Notice></div>}
                  <div className="section-label mb-1">Templates for {mod?.name}</div>
                  {templates.length === 0 ? <p className="mb-3 text-[13px] text-muted">No {CHANNEL_LABEL[channel].toLowerCase()} template for this module yet.</p> : (
                    <ul className="mb-3 divide-y divide-line rounded-lg border border-line">
                      {templates.map((t) => {
                        const used = rules.some((r) => r.template_id === t.id)
                        return (
                          <li key={t.id} className="flex items-center gap-2 px-3 py-2 text-[13px]">
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium">{t.name}</div>
                              <div className="truncate text-xs text-muted">{t.wa_template_name ? `Meta template ${t.wa_template_name}` : (t.subject ? `${t.subject} · ` : '') + t.body.slice(0, 80)}</div>
                            </div>
                            {can && <Button size="sm" onClick={() => setTpl({ channel, t })}>Edit</Button>}
                            {can && !used && <Button size="sm" variant="primary" onClick={() => setRule({ channel, r: null, templateId: t.id })}>Auto-send</Button>}
                            {can && <Button size="sm" variant="ghost" onClick={() => void remove(t)}>Delete</Button>}
                          </li>
                        )
                      })}
                    </ul>
                  )}
                  <div className="section-label mb-1">Sent when a record is created</div>
                  {rules.length === 0 ? <p className="mb-3 text-[13px] text-muted">No automation sends a {CHANNEL_LABEL[channel].toLowerCase()} for new {mod?.name ?? 'records'}.</p> : (
                    <ul className="mb-3 space-y-1.5">
                      {rules.map((r) => (
                        <li key={r.id} className="flex items-center gap-2 text-[13px]">
                          <Switch checked={r.enabled} disabled={!can} onChange={() => void toggle(r)} aria-label={`Enable ${r.name}`} />
                          <span className="min-w-0 flex-1 truncate">{r.name}<span className="text-muted"> · {d.templates.find((t) => t.id === r.template_id)?.name ?? 'missing template'}</span></span>
                          {can && <Button size="sm" variant="ghost" onClick={() => setRule({ channel, r })}>Edit</Button>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {can && <Button size="sm" icon="Plus" onClick={() => setTpl({ channel, t: null })}>New {CHANNEL_LABEL[channel].toLowerCase()} template</Button>}
                </Card>
              )
            })}
            {tpl && <TemplateDialog channel={tpl.channel} initial={tpl.t} waTemplates={waTemplates} defaultModuleRef={moduleId} onClose={() => setTpl(null)} onSaved={q.reload} />}
            {rule && <RuleDialog channel={rule.channel} initial={rule.r} templates={d.templates} defaults={{ moduleRef: moduleId, templateId: rule.templateId, name: `Auto-reply to new ${mod?.name ?? 'records'}` }} onClose={() => setRule(null)} onSaved={q.reload} />}
          </div>
        )}
      </Loadable>
    </div>
  )
}
