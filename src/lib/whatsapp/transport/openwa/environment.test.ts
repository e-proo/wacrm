import { describe, expect, it } from 'vitest'
import { canRotateOpenWAGateway, isOpenWATestProject } from './environment'

const legacy = 'https://pqirsnfupofhulmewakq.supabase.co'
const test1 = 'https://lsfrjqeqranzicjdupxt.supabase.co'

describe('TEST1 existing OpenWA gateway settings opt-in', () => {
  it('preserves legacy TEST behavior and does not widen the legacy gate', () => {
    expect(canRotateOpenWAGateway(legacy, 'off')).toBe(true)
    expect(isOpenWATestProject(legacy)).toBe(true)
    expect(isOpenWATestProject(test1)).toBe(false)
  })
  it('admits TEST1 only by explicit opt-in', () => {
    expect(canRotateOpenWAGateway(test1, 'off')).toBe(false)
    expect(canRotateOpenWAGateway(test1, 'on')).toBe(true)
  })
  it.each([
    'http://lsfrjqeqranzicjdupxt.supabase.co',
    'https://lsfrjqeqranzicjdupxt.supabase.co:442',
    'https://lsfrjqeqranzicjdupxt.supabase.co.example.com',
    'https://user@lsfrjqeqranzicjdupxt.supabase.co',
    'https://production.supabase.co',
    'not a URL',
  ])('does not allow %s', (url) => {
    expect(canRotateOpenWAGateway(url, 'on')).toBe(false)
  })
})
