import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TRANSITIONS } from '#/genius/intelligence/actionEngine'

const sql = readFileSync(join(process.cwd(), 'supabase/migrations/0350_genius_action_engine.sql'), 'utf8')
const code = sql.replace(/--.*$/gm, '')
const TABLES = [
  'genius_pending_actions',
  'genius_action_approvals',
  'genius_action_executions',
  'genius_change_journal',
  'genius_topic_ledger',
  'genius_design_drafts',
  'genius_entity_register',
  'genius_domain_events',
  'genius_outbox',
  'genius_workflow_executions',
  'genius_chat_events',
]
const tableBody = (t: string) => new RegExp(`create table if not exists public\\.${t} \\(([\\s\\S]*?)\\n\\);`).exec(code)?.[1] ?? ''

describe('0350 Genius action engine migration', () => {
  it('is additive and idempotent', () => {
    expect(code.match(/create table (?!if not exists)/g)).toBeNull()
    expect(code.match(/create (unique )?index (?!if not exists)/g)).toBeNull()
    expect(code.match(/create policy/g)?.length).toBe(code.match(/drop policy if exists/g)?.length)
    expect(code.match(/create trigger/g)?.length).toBe(code.match(/drop trigger if exists/g)?.length)
    expect(code).not.toMatch(/drop table|truncate|disable row level security|drop column/i)
    expect(code.match(/add column (?!if not exists)/g)).toBeNull()
  })

  it.each(TABLES)('%s exists with tenant scoping, RLS, own-rows select and no client writes', (t) => {
    expect(tableBody(t), t).toContain('tenant_id uuid not null')
    expect(code).toContain(`alter table public.${t} enable row level security`)
    expect(code).toContain(`revoke insert, update, delete on public.${t} from anon, authenticated`)
    expect(code).toMatch(new RegExp(`create policy \\w+ on public\\.${t} for select to authenticated using \\(tenant_id = auth\\.uid\\(\\)\\)`))
  })

  it('pending actions carry an idempotency key, a hash-format check and the full status list', () => {
    const body = tableBody('genius_pending_actions')
    expect(body).toContain('unique (tenant_id, idempotency_key)')
    expect(body).toMatch(/canonical_plan_hash text not null check \(canonical_plan_hash ~ '\^\[0-9a-f\]\{64\}\$'\)/)
    for (const s of Object.keys(TRANSITIONS)) expect(body).toContain(`'${s}'`)
  })

  it('the database transition trigger allows exactly the engine state machine and keeps the plan immutable', () => {
    const fn = /create or replace function public\.genius_pending_action_transition\(\)[\s\S]*?\$\$([\s\S]*?)\$\$;/.exec(code)?.[1] ?? ''
    expect(fn).toMatch(/plan is immutable/)
    expect(fn).toMatch(/new\.canonical_plan_hash is distinct from old\.canonical_plan_hash/)
    expect(fn).toMatch(/new\.status = 'approved' and old\.expires_at <= now\(\)/)
    for (const [from, to] of Object.entries(TRANSITIONS)) {
      if (!to.length) continue
      expect(fn, from).toContain(`when '${from}' then array[${to.map((s) => `'${s}'`).join(', ')}]`)
    }
  })

  it('one approval per action, unique execution and workflow idempotency keys, append-only journal and events', () => {
    expect(code).toMatch(/create unique index if not exists genius_action_approvals_once_idx on public\.genius_action_approvals \(action_id\) where decision = 'approved'/)
    expect(tableBody('genius_action_executions')).toMatch(/idempotency_key text not null[^,]*unique|unique \(idempotency_key\)/)
    expect(tableBody('genius_workflow_executions')).toMatch(/idempotency_key text not null[^,]*unique|unique \(idempotency_key\)/)
    expect(code).toMatch(/genius_change_journal_append_only before update on public\.genius_change_journal/)
    expect(code).toMatch(/genius_domain_events_append_only before update on public\.genius_domain_events/)
    expect(tableBody('genius_chat_events')).toMatch(/unique \(run_id, seq\)/)
  })

  it('the event emitter is service-role only and Discuss-only is a persisted conversation setting', () => {
    expect(code).toMatch(/revoke all on function public\.genius_emit_event\([^)]*\) from public, anon, authenticated/)
    expect(code).toContain('alter table public.geni_conversations add column if not exists discuss_only boolean not null default false')
  })
})
