import type { SchedulerPulse } from './scheduler-health'

/** SOF-104: read-only display contract, never an authorization check.
 * Callers must supply observations from the same server-scoped account/connection.
 * Unknown/missing signals must not be inferred from environment configuration.
 */
export interface TaskReadinessInput {
  pulse: SchedulerPulse | null
  workerEnabled: boolean | null
  outboundEnabled: boolean | null
  killSwitch: boolean | null
  sessionReady: boolean | null
  sessionPaused: boolean | null
  circuitOpen: boolean | null
  pilotEnabled: boolean | null
  taskPaused: boolean | null
}

export type TaskReadinessReason =
  | 'runtime_unobserved' | 'runtime_delayed' | 'runtime_stopped'
  | 'account_worker_disabled' | 'account_outbound_disabled'
  | 'account_kill_switch' | 'session_not_ready' | 'session_paused'
  | 'session_circuit_open' | 'task_paused' | 'policy_unobserved'

/** Account-level observations: session/task eligibility is deliberately not included. */
export function evaluateAccountTaskReadiness(input: Pick<TaskReadinessInput,
  'pulse' | 'workerEnabled' | 'outboundEnabled' | 'killSwitch'>) {
  const reasons: TaskReadinessReason[] = []
  const pulse = input.pulse?.state
  if (pulse === 'stopped') reasons.push('runtime_stopped')
  else if (pulse === 'delayed') reasons.push('runtime_delayed')
  else if (pulse !== 'healthy') reasons.push('runtime_unobserved')
  if (input.workerEnabled === false) reasons.push('account_worker_disabled')
  if (input.outboundEnabled === false) reasons.push('account_outbound_disabled')
  if (input.killSwitch === true) reasons.push('account_kill_switch')
  if ([input.workerEnabled,input.outboundEnabled,input.killSwitch]
    .some(value => typeof value !== 'boolean')) reasons.push('policy_unobserved')
  return {
    state: reasons.length ? 'attention_required' as const : 'signals_nominal' as const,
    reasons,
    runtime: pulse ?? 'missing',
    workerEnabled: input.workerEnabled,
    outboundEnabled: input.outboundEnabled,
    killSwitch: input.killSwitch,
  }
}

export function evaluateTaskReadiness(input: TaskReadinessInput) {
  const account = evaluateAccountTaskReadiness(input)
  const reasons = account.reasons.filter(reason => reason !== 'policy_unobserved') as TaskReadinessReason[]
  if (input.sessionReady === false) reasons.push('session_not_ready')
  if (input.sessionPaused === true) reasons.push('session_paused')
  if (input.circuitOpen === true) reasons.push('session_circuit_open')
  if (input.taskPaused === true) reasons.push('task_paused')
  if ([input.workerEnabled,input.outboundEnabled,input.killSwitch,input.sessionReady,
    input.sessionPaused,input.circuitOpen,input.taskPaused,input.pilotEnabled]
    .some(value => typeof value !== 'boolean')) reasons.push('policy_unobserved')
  return {
    state: reasons.length ? 'attention_required' as const : 'signals_nominal' as const,
    reasons,
    runtime: account.runtime,
    pilot: input.pilotEnabled === true ? 'on' as const :
      input.pilotEnabled === false ? 'off' as const : 'unknown' as const,
  }
}
