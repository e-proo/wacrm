/** SOF-106: a read-only presentation of existing scoped observations.
 * Never use this module as authorization or infer recipient consent from counts.
 */
export const OPERATIONS_FRESH_MS = 60_000
export function isFreshObservation(receivedAt: number | null, now: number): boolean {
  return receivedAt !== null && Number.isFinite(receivedAt) && Number.isFinite(now)
    && now >= receivedAt && now - receivedAt < OPERATIONS_FRESH_MS
}
export type ScheduleObservation = {
  enabledSchedules: number | null
  backlog: number | null
  backlogCap: number | null
  dead: number | null
  staleClaims: number | null
  dueLagSeconds: number | null
}
export function projectScheduleObservation(value: unknown): ScheduleObservation | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const number = (key: string) => {
    const v = row[key]
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
  }
  return {
    enabledSchedules:number('enabledSchedules'), backlog:number('backlog'),
    backlogCap:number('backlogCap'), dead:number('dead'), staleClaims:number('staleClaims'),
    dueLagSeconds:number('dueLagSeconds'),
  }
}
type WorkerObservation = {
  scheduler: {state: string}
  accountReadiness?: {workerEnabled: boolean | null; outboundEnabled: boolean | null; killSwitch: boolean | null}
  outbound: {queued?: number; inFlight: number; reconciliation?: number}
  truncated: boolean
}
export type OperationsState = 'unknown' | 'blocked' | 'paused' | 'degraded' | 'observed'
export function summarizeTaskOperations(worker: WorkerObservation | null): {state: OperationsState; reason: string} {
  if (!worker) return {state:'unknown',reason:'worker_unobserved'}
  const p = worker.accountReadiness
  if (p?.killSwitch === true) return {state:'blocked',reason:'kill_switch'}
  if (p?.outboundEnabled === false) return {state:'blocked',reason:'outbound_disabled'}
  if (p?.workerEnabled === false) return {state:'paused',reason:'worker_disabled'}
  if (typeof worker.outbound.reconciliation === 'number' && worker.outbound.reconciliation > 0)
    return {state:'degraded',reason:'reconciliation'}
  if (worker.scheduler.state === 'stopped' || worker.scheduler.state === 'delayed')
    return {state:'degraded',reason:'scheduler_unhealthy'}
  if (p?.killSwitch !== false || p.workerEnabled !== true || p.outboundEnabled !== true ||
      worker.scheduler.state !== 'healthy' || worker.truncated ||
      worker.outbound.reconciliation !== 0)
    return {state:'unknown',reason:'incomplete_observation'}
  return {state:'observed',reason:'account_signals_only'}
}
