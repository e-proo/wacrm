import { describe,it,expect } from 'vitest'
import { reviewCoverageForm,canAdvanceCoverageStep,coverageSubmissionFingerprint } from './coverage-form-review'
const valid={catalogFresh:true,agentValid:true,requestValid:true,routeSelected:true,routeReady:true,providerCompatible:true,
  targetIds:['a','b'],maxTargets:3,attempts:1,selectionChecked:true,outboundEnabled:true}
describe('SOF-107A local task review',()=>{
  it('allows preparation through review even when execution is disabled',()=>{
    const review=reviewCoverageForm({...valid,outboundEnabled:false})
    expect([1,2,3].map(step=>canAdvanceCoverageStep(step as 1|2|3,review))).toEqual([true,true,true])
    expect(review.canSubmit).toBe(false)
  })
  it.each([{catalogFresh:false},{agentValid:false},{requestValid:false},{routeSelected:false},
    {routeReady:false},{providerCompatible:false},{targetIds:[]},{targetIds:['a','a']},
    {targetIds:['a','b','c','d']},{selectionChecked:null},{selectionChecked:false},
    {attempts:0},{attempts:1.5},{attempts:21},{outboundEnabled:false}])('blocks invalid submission %j',patch=>{
    expect(reviewCoverageForm({...valid,...patch}).canSubmit).toBe(false)
  })
  it('keeps explicit ordered scope in the retry fingerprint',()=>{
    const input={agentId:'agent',coverageRequestId:'request',whatsappConnectionId:'route',
      selectedContactIds:['a','b'],maxTargets:2,maxAttemptsPerTarget:1}
    expect(coverageSubmissionFingerprint({...input})).toBe(coverageSubmissionFingerprint(input))
    expect(coverageSubmissionFingerprint({...input,selectedContactIds:['b','a']})).not.toBe(coverageSubmissionFingerprint(input))
    expect(coverageSubmissionFingerprint({...input,whatsappConnectionId:null})).not.toBe(coverageSubmissionFingerprint(input))
    expect(coverageSubmissionFingerprint({...input,maxAttemptsPerTarget:2})).not.toBe(coverageSubmissionFingerprint(input))
  })
  it('requires all local checks but never supplies a consent flag',()=>{
    const review=reviewCoverageForm(valid)
    expect(review.canSubmit).toBe(true)
    expect(review).not.toHaveProperty('consent')
    expect(canAdvanceCoverageStep(4,review)).toBe(false)
  })
})


it.each([{routeSelected:false},{routeReady:false},{providerCompatible:false}])(
  'requires an explicit ready and compatible route before opening the recipient step (%j)',
  override => {
    expect(canAdvanceCoverageStep(1,reviewCoverageForm({...valid,...override}))).toBe(false)
  },
)

it('lets an already selected route advance to recipient selection without requiring any recipients yet',()=>{
  const review=reviewCoverageForm({...valid,targetIds:[]})
  expect(canAdvanceCoverageStep(1,review)).toBe(true)
  expect(canAdvanceCoverageStep(2,review)).toBe(false)
})
