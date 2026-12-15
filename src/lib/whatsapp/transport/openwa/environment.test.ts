import { describe, expect, it } from 'vitest'
import { canRotateOpenWAGateway, isOpenWATestProject, testWorkerInvocationAllowed } from './environment'

const legacy = 'https://pqirsnfupofhulmewakq.supabase.co'
const test1 = 'https://lsfrjqeqranzicjdupxt.supabase.co'

describe('TEST1 existing OpenWA gateway settings opt-in', () => {
  it('preserves legacy TEST behavior and does not widen the legacy gate', () => {
    expect(canRotateOpenWAGateway(legacy, 'off')).toBe(true)
    expect(isOpenWATestProject(legacy)).toBe(true)
    expect(isOpenWATestProject(test1, 'off')).toBe(false)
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


describe('TEST1 runtime parity boundary', () => {
  it('recognizes only the two verified hosts and requires the new TEST1 setting', () => {
    expect(isOpenWATestProject(legacy, 'off')).toBe(true)
    expect(isOpenWATestProject(test1, 'off')).toBe(false)
    expect(isOpenWATestProject(test1, 'on')).toBe(true)
    expect(isOpenWATestProject('https://lsfrjqeqranzicjdupxt.supabase.co.example.net', 'on')).toBe(false)
    expect(isOpenWATestProject('https://user@lsfrjqeqranzicjdupxt.supabase.co', 'on')).toBe(false)
    expect(isOpenWATestProject('https://production.supabase.co', 'on')).toBe(false)
    expect(canRotateOpenWAGateway(test1, 'off')).toBe(false)
  })

  it('keeps TEST1 workers separately guarded', () => {
    const env = {NODE_ENV:'test' as const, NEXT_PUBLIC_SUPABASE_URL:test1, WACRM_TEST1_RUNTIME:'on'}
    expect(testWorkerInvocationAllowed(env)).toBe(false)
    expect(testWorkerInvocationAllowed({...env, WACRM_TEST_WORKERS_ACK:'I_ACCEPT_TEST_WHATSAPP_SENDS'})).toBe(true)
  })
})
