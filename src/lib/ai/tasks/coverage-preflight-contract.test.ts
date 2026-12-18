import {describe,it,expect} from 'vitest'
import {parseCoveragePreflight,observedSuppression,permitsQueueReview,isCoveragePreflight,type CoveragePreflight} from './coverage-preflight-contract'
const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const params=()=>new URLSearchParams({coverageRequestId:id(1),connectionId:id(2),contactIds:id(3)+','+id(4)})
describe('SOF-107B preflight contract',()=>{
  it('accepts ordered explicit targets and existing latest route',()=>{
    expect(parseCoveragePreflight(params())).toEqual({coverageRequestId:id(1),connectionId:id(2),contactIds:[id(3),id(4)]})
    const p=params();p.set('connectionId','latest');expect(parseCoveragePreflight(p)?.connectionId).toBeNull()
  })
  it.each(['accountId','actorId','requestId'])('rejects extra scope field %s',key=>{const p=params();p.set(key,id(9));expect(parseCoveragePreflight(p)).toBeNull()})
  it('rejects duplicates, repeated keys and oversized input',()=>{
    const p=params();p.set('contactIds',id(3)+','+id(3));expect(parseCoveragePreflight(p)).toBeNull()
    const q=params();q.append('connectionId',id(5));expect(parseCoveragePreflight(q)).toBeNull()
    const r=params();r.set('contactIds',Array.from({length:21},(_,i)=>id(i+10)).join(','));expect(parseCoveragePreflight(r)).toBeNull()
  })
  it('matches active suppression semantics without treating expiry as consent',()=>{
    const now=Date.parse('2026-12-12T00:00:00Z')
    expect(observedSuppression([{state:'opted_out',suppressed_until:null}],now)).toBe('active')
    expect(observedSuppression([{state:'blocked',suppressed_until:'2026-12-13T00:00:00Z'}],now)).toBe('active')
    expect(observedSuppression([{state:'blocked',suppressed_until:'2026-12-12T00:00:00Z'}],now)).toBe('none_observed')
    expect(observedSuppression([{state:'blocked',suppressed_until:'bad'}],now)).toBe('unknown')
  })
  const result:CoveragePreflight={observedAt:'2026-12-12T00:00:00Z',request:'active',runtime:'enabled',route:'openwa',pilot:'on',pilotReview:'deferred',ownerReview:'denied',
    recipients:[{contactId:id(3),name:null,selection:'present',suppression:'none_observed',evidence:'recipient_consent_required'}]}
  it('rejects malformed results and missing or reordered rows',()=>{
    expect(isCoveragePreflight(result,[id(3)])).toBe(true)
    expect(isCoveragePreflight({...result,route:undefined},[id(3)])).toBe(false)
    expect(isCoveragePreflight({...result,recipients:[null]},[id(3)])).toBe(false)
    expect(isCoveragePreflight(result,[id(4)])).toBe(false)
  })
  it('blocks missing, reordered or suppressed targets; does not silently omit',()=>{
    expect(permitsQueueReview(result,[id(3)])).toBe(true)
    expect(permitsQueueReview(result,[id(4)])).toBe(false)
    expect(permitsQueueReview(result,[id(3),id(4)])).toBe(false)
    expect(permitsQueueReview({...result,recipients:[{...result.recipients[0],suppression:'active'}]},[id(3)])).toBe(false)
    expect(permitsQueueReview({...result,recipients:[{...result.recipients[0],selection:'requester'}]},[id(3)])).toBe(false)
    expect(permitsQueueReview({...result,runtime:'blocked'},[id(3)])).toBe(false)
  })
})
