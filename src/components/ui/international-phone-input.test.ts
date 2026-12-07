import { describe, expect, it } from 'vitest'
import { getInternationalPhoneInputValue, parseInternationalPhoneInput } from './international-phone-input'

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

describe('InternationalPhoneInput emitted value', () => {
  it('uses explicit international parsing when enabled and keeps the parsed country', () => {
    expect(getInternationalPhoneInputValue('+1 202 555 0123', 'YE', true)).toMatchObject({
      country: 'US',
      e164: '+12025550123',
      valid: true,
    })
  })

  it('accepts a matching unprefixed calling code when international input is enabled', () => {
    expect(getInternationalPhoneInputValue('967777123456', 'YE', true)).toMatchObject({
      country: 'YE',
      e164: '+967777123456',
      valid: true,
    })
  })

  it('keeps legacy callers scoped to the visibly selected country by default', () => {
    expect(getInternationalPhoneInputValue('777123456', 'YE')).toMatchObject({
      country: 'YE',
      e164: '+967777123456',
      valid: true,
    })
    expect(getInternationalPhoneInputValue('+12025550123', 'YE')).toMatchObject({
      country: 'YE',
      e164: '',
      valid: false,
    })
  })
})
