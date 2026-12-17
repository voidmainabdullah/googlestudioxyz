import { z } from 'zod'
import type { DataFlowDefinition } from './types'

/** The stored / API shape of a data flow. Strict: unknown keys are refused, ids follow the CRM id rules. */
const Id = z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/)
const FieldRefS = z.object({ objectId: Id, fieldId: Id }).strict()
const Scalar = z.union([z.string().max(2000), z.number(), z.boolean(), z.null()])
const Value = z.union([Scalar, z.array(z.union([z.string().max(500), z.number()])).max(100)])

export const DataFlowInput = z.object({
  id: Id,
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional(),
  source: FieldRefS,
  target: FieldRefS,
  path: z.array(z.object({ fieldId: Id, objectId: Id, direction: z.enum(['forward', 'reverse']) }).strict()).max(3).default([]),
  trigger: z.object({ type: z.enum(['record.created', 'record.updated', 'record.created_or_updated', 'field.changed']), fields: z.array(Id).max(30).optional() }).strict().default({ type: 'record.created_or_updated' }),
  conditions: z.array(z.union([
    z.object({ expr: z.string().min(1).max(4000) }).strict(),
    z.object({ fieldId: Id, op: z.enum(['equals', 'not_equals', 'in', 'empty', 'not_empty', 'greater', 'less']), value: Value.optional() }).strict(),
  ])).max(20).default([]),
  value: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('copy') }).strict(),
    z.object({ kind: z.literal('map'), map: z.array(z.object({ from: z.union([z.string().max(500), z.number(), z.boolean()]), to: Value }).strict()).min(1).max(200), default: z.object({ to: Value }).strict().optional() }).strict(),
    z.object({ kind: z.literal('constant'), value: Value }).strict(),
    z.object({ kind: z.literal('expression'), expr: z.string().min(1).max(4000) }).strict(),
  ]).default({ kind: 'copy' }),
  nullHandling: z.object({ mode: z.enum(['skip', 'clear', 'default']), default: Value.optional() }).strict().default({ mode: 'skip' }),
  conflictPolicy: z.enum(['overwrite', 'keep_existing']).default('overwrite'),
  onMissingTarget: z.enum(['skip', 'fail']).default('skip'),
  onMultipleTargets: z.enum(['all', 'first', 'fail']).default('all'),
  maxDepth: z.number().int().min(1).max(8).optional(),
  maxAttempts: z.number().int().min(1).max(10).optional(),
}).strict()
export type DataFlowInput = z.input<typeof DataFlowInput>

/** API input -> a full definition. New and edited flows are never enabled here: activation is a separate, explicit step. */
export function toDefinition(input: DataFlowInput, workspaceId: string, version = 1): DataFlowDefinition {
  const p = DataFlowInput.parse(input)
  return { ...p, workspaceId, version, enabled: false, activatedBy: null }
}
