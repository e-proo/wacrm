import {describe,expect,it} from 'vitest'
import {coverageSelectionPresentation} from './agent-task-contact-status'

describe('SOF-105 advisory contact selection labels',()=>{
  it('distinguishes unobserved and pending from a missing coverage match',()=>{
    expect(coverageSelectionPresentation(true).label).toBe('جارٍ فحص السجل')
    expect(coverageSelectionPresentation(false).label).toBe('لم يُتحقق من السجل')
  })
  it('keeps missing supplier history advisory',()=>{
    expect(coverageSelectionPresentation(false,{eligible:false,reason:'not_eligible_supplier'}).tone).toBe('neutral')
  })
  it.each(['contact_not_found','requester_contact'])('marks an actual selection restriction %s',reason=>{
    expect(coverageSelectionPresentation(false,{eligible:false,reason}).tone).toBe('blocked')
  })
  it('describes a match as coverage history only',()=>{
    expect(coverageSelectionPresentation(false,{eligible:true}).label).toBe('سجل تغطية مطابق')
  })
})
