import type { SupabaseClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { previewSingleTaskTrialRun } from './single-task-trial-preview'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const scope = { accountId: id(1), taskId: id(2), targetId: id(3), runId: id(4), createdNotBefore: '2026-12-16T01:25:00.000Z' }
const now = new Date('2026-12-16T01:30:00.000Z')
const task = { id: scope.taskId, account_id: scope.accountId, created_at: '2026-12-16T01:26:00Z',
  status: 'paused', task_type: 'coverage.sourcing', task_type_version: 2, trigger_type: 'manual',
  channel: 'whatsapp', max_targets: 1, max_attempts_per_target: 1 }
const run = { id: scope.runId, account_id: scope.accountId, task_id: scope.taskId, task_target_id: scope.targetId,
  run_mode: 'outbound', status: 'queued' }

function setup(taskRow: unknown = task, runRow: unknown = run, error: unknown = null) {
  const calls: unknown[][] = []
  const rpc = vi.fn(() => { throw Error('preview must not call RPCs') })
  const from = vi.fn((table: string) => {
    const q = {
      select(fields: string) { calls.push([table, 'select', fields]); return q },
      eq(column: string, value: string) { calls.push([table, 'eq', column, value]); return q },
      gte(column: string, value: string) { calls.push([table, 'gte', column, value]); return q },
      lte(column: string, value: string) { calls.push([table, 'lte', column, value]); return q },
      async maybeSingle() { return { data: table === 'ai_agent_tasks' ? taskRow : runRow, error } },
    }
    return q
  })
  return { db: { from, rpc } as unknown as SupabaseClient, calls, from, rpc }
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://lsfrjqeqranzicjdupxt.supabase.co')
  vi.stubEnv('WACRM_TEST_SUPABASE_URLS', '')
  vi.stubEnv('OPENWA_PILOT_MODE', 'off')
})
afterEach(() => vi.unstubAllEnvs())

describe('one new TEST task: exact read-only scope', () => {
  it('reads only the exact fresh Task and exact queued Run; never grants sending', async () => {
    const t = setup()
    expect(await previewSingleTaskTrialRun(t.db, scope, now))
      .toEqual({ status: 'ready_for_review', sendAuthorized: false })
    expect(t.calls).toEqual(expect.arrayContaining([
      ['ai_agent_tasks', 'eq', 'account_id', scope.accountId],
      ['ai_agent_tasks', 'eq', 'id', scope.taskId],
      ['ai_agent_tasks', 'gte', 'created_at', scope.createdNotBefore],
      ['ai_agent_runs', 'eq', 'account_id', scope.accountId],
      ['ai_agent_runs', 'eq', 'task_id', scope.taskId],
      ['ai_agent_runs', 'eq', 'task_target_id', scope.targetId],
      ['ai_agent_runs', 'eq', 'id', scope.runId],
      ['ai_agent_runs', 'eq', 'status', 'queued'],
    ]))
    expect(t.rpc).not.toHaveBeenCalled()
  })

  it.each([
    { created_at: '2026-12-16T01:24:59Z' }, { created_at: '2026-12-16T02:00:00Z' },
    { max_targets: 2 }, { max_attempts_per_target: 2 }, { trigger_type: 'schedule' },
  ])('rejects an old, future, scheduled or expanded scope: %j', async patch => {
    const t = setup({ ...task, ...patch })
    expect(await previewSingleTaskTrialRun(t.db, scope, now)).toEqual({ status: 'scope_not_ready', sendAuthorized: false })
    expect(t.rpc).not.toHaveBeenCalled()
  })

  it.each([{ id: id(8) }, { account_id: id(8) }, { task_target_id: id(8) }, { status: 'completed' }])(
    'never substitutes the wrong or completed run: %j', async patch => {
      const t = setup(task, { ...run, ...patch })
      expect(await previewSingleTaskTrialRun(t.db, scope, now)).toEqual({ status: 'scope_not_ready', sendAuthorized: false })
    },
  )

  it('fails closed on unreadable data', async () => {
    const t = setup(task, run, new Error('unavailable'))
    expect(await previewSingleTaskTrialRun(t.db, scope, now)).toEqual({ status: 'preview_unavailable', sendAuthorized: false })
  })

  it('rejects malformed and expired operator windows and non-TEST before querying', async () => {
    const t = setup()
    for (const patch of [{ runId: '' }, { createdNotBefore: '2026-12-16T00:29:00.000Z' }]) {
      expect(await previewSingleTaskTrialRun(t.db, { ...scope, ...patch }, now))
        .toEqual({ status: 'invalid_scope', sendAuthorized: false })
    }
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://production-example.supabase.co')
    expect(await previewSingleTaskTrialRun(t.db, scope, now)).toEqual({ status: 'not_test', sendAuthorized: false })
    expect(t.from).not.toHaveBeenCalled()
  })
})
