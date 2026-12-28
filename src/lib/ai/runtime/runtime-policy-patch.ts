/** User-editable runtime settings only. Never accepts task execution controls. */
const booleanKeys = {
  multiAgentEnabled: 'multi_agent_enabled',
  adminPlaneEnabled: 'admin_plane_enabled',
  nativeToolsEnabled: 'native_tools_enabled',
  proposalToolsEnabled: 'proposal_tools_enabled',
  recoveryWorkerEnabled: 'recovery_worker_enabled',
  killSwitch: 'kill_switch',
} as const
const budgetKeys = {
  dailyInputTokenBudget: 'daily_input_token_budget',
  dailyOutputTokenBudget: 'daily_output_token_budget',
} as const
export type RuntimePolicyPatch = Partial<Record<
  typeof booleanKeys[keyof typeof booleanKeys], boolean
>> & Partial<Record<typeof budgetKeys[keyof typeof budgetKeys], number | null>> & {
  max_runs_per_minute?: number
}
export type PatchResult = { ok: true; patch: RuntimePolicyPatch } | { ok: false; error: string }
export function parseRuntimePolicyPatch(body: unknown): PatchResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Expected a JSON object' }
  }
  const values = body as Record<string, unknown>
  const patch: RuntimePolicyPatch = {}
  const allowed = new Set([...Object.keys(booleanKeys), ...Object.keys(budgetKeys), 'maxRunsPerMinute'])
  for (const key of Object.keys(values)) {
    if (!allowed.has(key)) return { ok: false, error: 'Unsupported runtime policy field' }
  }
  for (const key of Object.keys(booleanKeys) as (keyof typeof booleanKeys)[]) {
    if (!Object.hasOwn(values, key)) continue
    const value = values[key]
    if (typeof value !== 'boolean') return { ok: false, error: `${key} must be boolean` }
    patch[booleanKeys[key]] = value
  }
  for (const key of Object.keys(budgetKeys) as (keyof typeof budgetKeys)[]) {
    if (!Object.hasOwn(values, key)) continue
    const value = values[key]
    if (value !== null && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) {
      return { ok: false, error: `${key} must be null or a non-negative safe integer` }
    }
    patch[budgetKeys[key]] = value
  }
  if (Object.hasOwn(values, 'maxRunsPerMinute')) {
    const value = values.maxRunsPerMinute
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 1000) {
      return { ok: false, error: 'maxRunsPerMinute must be an integer from 1 to 1000' }
    }
    patch.max_runs_per_minute = value
  }
  return { ok: true, patch }
}
