/**
 * How a change is named to a person: "Created module · Students", never "module.add module:mod_0cd6c0_students". The system id stays
 * in the data (and in the element's test id); what is drawn is the name, or, for an older card with no name, the readable part of the id.
 */
const KIND: Record<string, string> = { module: 'module', field: 'field', form: 'form', view: 'view', dashboard: 'dashboard', workflow: 'automation', role: 'role', relationship: 'relationship', dataflow: 'data flow', calculation: 'calculation', rule: 'rule', object: 'item', record: 'record' }
const OP: Record<string, string> = { add: 'Created', create: 'Created', update: 'Updated', modify: 'Updated', remove: 'Removed', delete: 'Removed', archive: 'Archived', enable: 'Switched on', disable: 'Switched off', activate: 'Activated', save: 'Saved', restore: 'Restored' }

/** `mod_0cd6c0_students` -> `Students`; `form_ab12cd_new_tenant` -> `New tenant` */
export function readableId(id: string): string {
  const tail = id.replace(/^[a-z]+:/, '').replace(/^(?:mod|form|view|wf|dash|role_ai)_(?:[0-9a-f]{6}_)?/, '')
  const words = tail.replace(/[_-]+/g, ' ').trim()
  return words ? words[0].toUpperCase() + words.slice(1) : id
}

export function actionTitle(a: { type: string; id: string; label?: string }): { verb: string; name: string } {
  const [kind = '', op = ''] = a.type.split('.')
  const noun = KIND[kind] ?? kind.replace(/_/g, ' ')
  const verb = `${OP[op] ?? (op ? op[0].toUpperCase() + op.slice(1) : 'Changed')}${noun ? ` ${noun}` : ''}`
  return { verb, name: a.label?.trim() || readableId(a.id) }
}
