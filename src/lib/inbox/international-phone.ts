import { parsePhoneNumberFromString } from 'libphonenumber-js/max'

const INTERNATIONAL_DIGITS = /^[1-9][0-9]{6,14}$/

/**
 * Validate an explicit international number against libphonenumber's full
 * numbering-plan metadata. The API accepts E.164 with or without a leading
 * plus, but never guesses a country for local or ambiguous input.
 */
export function normalizeValidInternationalPhone(value: string): string | null {
  const digits = value.startsWith('+') ? value.slice(1) : value
  if (!INTERNATIONAL_DIGITS.test(digits)) return null

  const parsed = parsePhoneNumberFromString('+' + digits)
  if (!parsed || !parsed.isValid() || parsed.number !== '+' + digits) return null
  return parsed.number
}
