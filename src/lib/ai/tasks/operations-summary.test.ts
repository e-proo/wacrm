import {describe,it,expect} from 'vitest'
import {isFreshObservation,projectScheduleObservation,summarizeTaskOperations} from './operations-summary'
const healthy={scheduler:{state:'healthy'},accountReadiness:{workerEnabled:true,outboundEnabled:true,killSwitch:false},outbound:{inFlight:0,reconciliation:0},truncated:false}
describe('operations summary',()=>{
  it('expires snapshots, rejects missing and backwards clock observations',()=>{
    expect(isFreshObservation(1000,60999)).toBe(true)
    expect(isFreshObservation(1000,61000)).toBe(false)
    expect(isFreshObservation(null,2000)).toBe(false)
    expect(isFreshObservation(2000,1000)).toBe(false)
  })
  it('does not equate healthy heartbeat with account permission',()=>{
    expect(summarizeTaskOperations({...healthy,accountReadiness:{...healthy.accountReadiness,workerEnabled:false}}).state).toBe('paused')
    expect(summarizeTaskOperations({...healthy,accountReadiness:{...healthy.accountReadiness,outboundEnabled:false}}).state).toBe('blocked')
    expect(summarizeTaskOperations({...healthy,accountReadiness:{...healthy.accountReadiness,killSwitch:true}}).reason).toBe('kill_switch')
  })
  it('separates unknown, degraded and observed signals without claiming send authorization',()=>{
    expect(summarizeTaskOperations(null).state).toBe('unknown')
    expect(summarizeTaskOperations({...healthy,accountReadiness:undefined}).state).toBe('unknown')
    expect(summarizeTaskOperations({...healthy,accountReadiness:{...healthy.accountReadiness,workerEnabled:null}}).state).toBe('unknown')
    expect(summarizeTaskOperations({...healthy,truncated:true}).state).toBe('unknown')
    expect(summarizeTaskOperations({...healthy,outbound:{inFlight:0}}).state).toBe('unknown')
    expect(summarizeTaskOperations({...healthy,scheduler:{state:'stopped'}}).state).toBe('degraded')
    expect(summarizeTaskOperations({...healthy,outbound:{inFlight:1,reconciliation:1}}).reason).toBe('reconciliation')
    expect(summarizeTaskOperations(healthy)).toEqual({state:'observed',reason:'account_signals_only'})
  })
  it('does not fabricate schedule counts from malformed or missing fields',()=>{
    expect(projectScheduleObservation(null)).toBeNull()
    expect(projectScheduleObservation({enabledSchedules:0,backlog:2,dead:-1,staleClaims:'0',dueLagSeconds:NaN})).toEqual({
      enabledSchedules:0,backlog:2,backlogCap:null,dead:null,staleClaims:null,dueLagSeconds:null,
    })
  })
})
