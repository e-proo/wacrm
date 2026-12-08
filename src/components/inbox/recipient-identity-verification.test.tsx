import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  RecipientIdentityVerification,
  shouldShowRecipientIdentityVerification,
} from './recipient-identity-verification'

const labels = {
  notice: 'identity verification notice',
  buttonLabel: 'verify recipient identity',
  loadingLabel: 'checking recipient identity',
}
const readyScope = {
  provider: 'openwa',
  blockedReason: 'recipient_unverified',
  hasSelectedConnection: true,
  selectedReady: true,
  selectedArchived: false,
}
function markup(overrides: Partial<React.ComponentProps<typeof RecipientIdentityVerification>> = {}) {
  return renderToStaticMarkup(React.createElement(RecipientIdentityVerification, {
    show: true,
    busy: false,
    disabled: false,
    notice: labels.notice,
    buttonLabel: labels.buttonLabel,
    loadingLabel: labels.loadingLabel,
    resultLabel: null,
    onVerify: vi.fn(),
    ...overrides,
  }))
}

describe('ScopedActionPane recipient identity verification view', () => {
  it('shows the explicit verify action only for an unresolved ready OpenWA recipient', () => {
    expect(shouldShowRecipientIdentityVerification({ ...readyScope, result: null })).toBe(true)
    expect(shouldShowRecipientIdentityVerification({ ...readyScope, result: 'identityVerifyVerified' })).toBe(false)
    expect(shouldShowRecipientIdentityVerification({ ...readyScope, result: 'identityVerifyAlreadyResolved' })).toBe(false)
    expect(shouldShowRecipientIdentityVerification({ ...readyScope, result: 'identityVerifyNoMapping' })).toBe(true)
    expect(shouldShowRecipientIdentityVerification({ ...readyScope, result: 'identityVerifyExpired' })).toBe(true)
    expect(shouldShowRecipientIdentityVerification({ ...readyScope, provider: 'meta_cloud', result: null })).toBe(false)
    expect(shouldShowRecipientIdentityVerification({ ...readyScope, selectedReady: false, result: null })).toBe(false)
  })

  it('renders a disabled loading state while the lookup is running', () => {
    const html = markup({ busy: true, disabled: true })
    expect(html).toContain(labels.loadingLabel)
    expect(html).toContain('disabled')
  })

  it('renders success without leaving a redundant verify button visible', () => {
    const html = markup({ show: false, resultLabel: 'identity proof saved' })
    expect(html).toContain('identity proof saved')
    expect(html).not.toContain('<button')
  })

  it('keeps the retry action and failure message after a lookup failure', () => {
    const html = markup({ resultLabel: 'no phone-to-LID mapping' })
    expect(html).toContain(labels.buttonLabel)
    expect(html).toContain('no phone-to-LID mapping')
  })

  it('shows the expired-proof message and re-verification action after the 24-hour proof expires', () => {
    expect(shouldShowRecipientIdentityVerification({ ...readyScope, result: 'identityVerifyExpired' })).toBe(true)
    const html = markup({ resultLabel: 'the 24-hour identity proof has expired' })
    expect(html).toContain('the 24-hour identity proof has expired')
    expect(html).toContain(labels.buttonLabel)
  })
})
