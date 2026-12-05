import { describe, expect, it } from 'vitest'
import { parseInternationalPhoneInput } from './international-phone-input'

describe('InternationalPhoneInput international paste parsing', () => {
  it('accepts an explicit plus-prefixed E.164 number and selects its country', () => {
    expect(parseInternationalPhoneInput('+967777123456', 'US')).toMatchObject({ country: 'YE', e164: '+967777123456', valid: true })
  })
  it('accepts unprefixed international digits only when the selected calling code matches', () => {
    expect(parseInternationalPhoneInput('967777123456', 'YE')).toMatchObject({ country: 'YE', e164: '+967777123456', valid: true })
  })
  it('strips separators from a pasted international number', () => {
    expect(parseInternationalPhoneInput('+967 (777) 123-456', 'US')).toMatchObject({
      country: 'YE', e164: '+967777123456', valid: true,
    })
  })
  it('normalizes local digits using the visibly selected country', () => {
    expect(parseInternationalPhoneInput('777123456', 'YE')).toMatchObject({ country: 'YE', e164: '+967777123456', valid: true })
  })
  it('does not guess a country for ambiguous or invalid input', () => {
    expect(parseInternationalPhoneInput('1234', 'US')).toMatchObject({ country: 'US', e164: '', valid: false })
    expect(parseInternationalPhoneInput('+not-a-number', 'US')).toMatchObject({ e164: '', valid: false })
  })
})
