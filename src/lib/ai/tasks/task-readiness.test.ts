import { describe, expect, it } from 'vitest'
import { evaluateSchedulerPulse } from './scheduler-health'
import { evaluateAccountTaskReadiness, evaluateTaskReadiness, type TaskReadinessInput } from './task-readiness'

const now = Date.parse('2026-12-09T00:00:00Z')
const nominal: TaskReadinessInput = {
  pulse: evaluateSchedulerPulse({runnerLastSucceededAt: new Date(now).toISOString()},now),
  workerEnabled: true, outboundEnabled: true, killSwitch: false,
  sessionReady: true, sessionPaused: false, circuitOpen: false,
  taskPaused: false, pilotEnabled: false,
}

describe('SOF-104 observed readiness (not send permission)', () => {
  it('separates Pilot from runtime and account permission', () => {
    expect(evaluateTaskReadiness(nominal)).toMatchObject({state:'signals_nominal',pilot:'off',reasons:[]})
    expect(evaluateTaskReadiness({...nominal,pilotEnabled:true})).toMatchObject({state:'signals_nominal',pilot:'on'})
  })
  it('reports all independent blockers even with a fresh heartbeat', () => {
    expect(evaluateTaskReadiness({...nominal,workerEnabled:false,outboundEnabled:false,
      killSwitch:true,sessionReady:false,sessionPaused:true,circuitOpen:true,taskPaused:true}).reasons)
      .toEqual(['account_worker_disabled','account_outbound_disabled','account_kill_switch',
        'session_not_ready','session_paused','session_circuit_open','task_paused'])
  })
  it.each([[90,'runtime_delayed'],[180,'runtime_stopped']] as const)('reports heartbeat age %i', (age,reason) => {
    const pulse = evaluateSchedulerPulse({runnerLastSucceededAt:new Date(now-age*1000).toISOString()},now)
    expect(evaluateTaskReadiness({...nominal,pulse}).reasons).toContain(reason)
  })
  it('does not equate missing observations with enabled policy', () => {
    expect(evaluateTaskReadiness({...nominal,pulse:null,workerEnabled:null,pilotEnabled:null}))
      .toMatchObject({state:'attention_required',pilot:'unknown',reasons:['runtime_unobserved','policy_unobserved']})
  })
})

describe('SOF-104 account-only readiness', () => {
  it('reports observed independent account signals without requiring a session', () => {
    expect(evaluateAccountTaskReadiness(nominal)).toMatchObject({state:'signals_nominal',
      workerEnabled:true,outboundEnabled:true,killSwitch:false,reasons:[]})
  })
  it('never substitutes the historic worker default for absent observed policy', () => {
    expect(evaluateAccountTaskReadiness({...nominal,workerEnabled:null,outboundEnabled:null,killSwitch:null}))
      .toMatchObject({state:'attention_required',reasons:['policy_unobserved'],workerEnabled:null})
  })
})
