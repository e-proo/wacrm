/** SOF-107A: local form review, not an authorization or consent decision.
 * Server still validates the published revision, route, recipients and policy.
 */
export type CoverageFormStep = 1 | 2 | 3 | 4
export interface CoverageFormReviewInput {
  catalogFresh: boolean
  agentValid: boolean
  requestValid: boolean
  routeSelected: boolean
  routeReady: boolean
  providerCompatible: boolean
  targetIds: readonly string[]
  maxTargets: number
  attempts: number
  selectionChecked: boolean | null
  outboundEnabled: boolean
}
export function reviewCoverageForm(input: CoverageFormReviewInput) {
  const selectionValid = input.targetIds.length > 0 &&
    input.targetIds.length <= input.maxTargets &&
    input.targetIds.every(id => id.trim().length > 0) &&
    new Set(input.targetIds).size === input.targetIds.length
  const step1 = input.catalogFresh && input.agentValid && input.requestValid &&
    input.routeSelected && input.routeReady && input.providerCompatible
  const step2 = step1 && selectionValid
  const step3 = step2 && input.selectionChecked === true
  const attemptsValid = Number.isInteger(input.attempts) && input.attempts >= 1 && input.attempts <= 20
  return {
    step1,step2,step3,attemptsValid,
    canSubmit:step3 && attemptsValid && input.outboundEnabled,
  }
}
export function canAdvanceCoverageStep(step: CoverageFormStep, review: ReturnType<typeof reviewCoverageForm>) {
  return step === 1 ? review.step1 : step === 2 ? review.step2 : step === 3 ? review.step3 : false
}
export function coverageSubmissionFingerprint(input: {
  agentId:string;coverageRequestId:string;whatsappConnectionId:string|null
  selectedContactIds:readonly string[];maxTargets:number;maxAttemptsPerTarget:number
}) {
  // Explicit order matches the existing ordered target selection contract.
  return JSON.stringify([input.agentId,input.coverageRequestId,input.whatsappConnectionId,
    input.selectedContactIds,input.maxTargets,input.maxAttemptsPerTarget])
}
