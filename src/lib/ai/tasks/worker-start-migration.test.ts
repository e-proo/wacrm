import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const sql = readFileSync(new URL('../../../../supabase/migrations/20261216023000_owner_task_worker_start.sql', import.meta.url), 'utf8')

describe('reviewed owner worker-start migration contract', () => {
  it('asserts exact account ownership and remains callable only by the server', () => {
    expect(sql).toMatch(/p\.account_id = p_account_id AND p\.user_id = p_actor_user_id\s+AND p\.account_role::text = 'owner'/)
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.enable_reviewed_test_agent_task_worker\(uuid, uuid\)\s+FROM PUBLIC, anon, authenticated/)
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.enable_reviewed_test_agent_task_worker\(uuid, uuid\)\s+TO service_role/)
  })
  it('uses the existing per-account cutover/pause fences before checking inherited work and auditing enablement', () => {
    const auditedEnable = sql.indexOf('RETURN public.set_agent_task_worker_enabled(p_account_id, p_actor_user_id, true)')
    expect(auditedEnable).toBeGreaterThan(0)
    const guardSql = sql.slice(0, auditedEnable)
    expect(guardSql).toContain("p_account_id::text || ':agent-task-cutover', 6518")
    expect(guardSql).toContain('FROM public.ai_runtime_policies WHERE account_id = p_account_id FOR UPDATE')
    for (const table of [
      'ai_agent_tasks', 'ai_agent_runs', 'ai_agent_task_triggers',
      'ai_agent_task_trigger_firings', 'ai_agent_task_outbound_messages',
    ]) {
      expect(guardSql).toContain(`FROM public.${table}\n    WHERE account_id = p_account_id`)
    }
    expect(guardSql).toContain("'scheduled', 'queued', 'running', 'paused'")
    expect(guardSql).toContain("'reserved', 'sending', 'requires_reconciliation'")
    expect(sql).not.toMatch(/(?:UPDATE|INSERT INTO)\s+public\.ai_agent_tasks/)
    expect(sql).not.toContain('outbound_task_delivery_enabled')
  })
})
