import { z } from 'zod'
import { visibleConfig } from '../ai/context-manager'
import type { ConfigModel } from '../config/model'
import type { Actor } from '../permissions/policy'
import type { ToolSpec } from './react'

/** Read-only tools over the app's own state, for the router to look before it decides. They see only what the person may see. */
export function stateObservers(cfg: () => ConfigModel, actor: () => Actor): ToolSpec[] {
  const vis = () => visibleConfig(cfg(), actor())
  const mods = () => vis().modules.filter((m) => !m.system && !m.archived)
  return [
    {
      name: 'list_modules', readOnly: true, schema: z.object({}).strict(),
      description: 'List the modules (tables) that exist, with how many fields each has. Use it to check what the person may be referring to.',
      run: () => mods().slice(0, 60).map((m) => ({ name: m.name, fields: m.fields.length })),
    },
    {
      name: 'describe_module', readOnly: true, schema: z.object({ module: z.string().min(1).max(120) }).strict(),
      description: 'List the field names and types of one module, by name.',
      run: ({ module }) => {
        const q = module.toLowerCase()
        const m = mods().find((x) => x.name.toLowerCase() === q || x.id.toLowerCase() === q) ?? mods().find((x) => x.name.toLowerCase().includes(q))
        return m ? { name: m.name, fields: m.fields.slice(0, 60).map((f) => ({ name: f.label, type: f.type })) } : { error: `no module called "${module}"`, modules: mods().slice(0, 30).map((x) => x.name) }
      },
    },
    {
      name: 'list_workflows', readOnly: true, schema: z.object({}).strict(),
      description: 'List the automations that exist, with whether each is on.',
      run: () => vis().workflows.slice(0, 40).map((w) => ({ name: w.name, on: !!w.enabled })),
    },
    {
      name: 'list_dashboards', readOnly: true, schema: z.object({}).strict(),
      description: 'List the dashboards that exist, with how many widgets each has.',
      run: () => vis().dashboards.slice(0, 30).map((d) => ({ name: d.name, widgets: d.widgets.length })),
    },
  ]
}
