import { Button } from '@/components/ui/button'

export type IdentityVerificationResult =
  | 'identityVerifyVerified' | 'identityVerifyAlreadyResolved' | 'identityVerifyExpired'
  | 'identityVerifyNoMapping' | 'identityVerifyMismatch' | 'identityVerifyTimeout'
  | 'identityVerifyForbidden' | 'identityVerifyUnsupported' | 'identityVerifyRateLimited'
  | 'identityVerifyInvalidResponse' | 'identityVerifySessionChanged'
  | 'identityVerifyContactUnavailable' | 'identityVerifyConflict' | 'identityVerifyUnavailable'

export function shouldShowRecipientIdentityVerification(input: {
  provider: string | null
  blockedReason: string | null | undefined
  hasSelectedConnection: boolean
  selectedReady: boolean
  selectedArchived: boolean
  result: IdentityVerificationResult | null
}): boolean {
  return input.provider === 'openwa'
    && input.blockedReason === 'recipient_unverified'
    && input.hasSelectedConnection
    && input.selectedReady
    && !input.selectedArchived
    && input.result !== 'identityVerifyVerified'
    && input.result !== 'identityVerifyAlreadyResolved'
}

type Props = {
  show: boolean
  busy: boolean
  disabled: boolean
  notice: string
  buttonLabel: string
  loadingLabel: string
  resultLabel: string | null
  onVerify: () => void
}

export function RecipientIdentityVerification({
  show, busy, disabled, notice, buttonLabel, loadingLabel, resultLabel, onVerify,
}: Props) {
  return <>
    {show && <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
      <p className="text-muted-foreground">{notice}</p>
      <Button type="button" variant="outline" className="min-h-11" disabled={disabled || busy} onClick={onVerify}>
        {busy ? loadingLabel : buttonLabel}
      </Button>
    </div>}
    {resultLabel && <p role="status" aria-live="polite" className="text-xs text-muted-foreground">{resultLabel}</p>}
  </>
}
