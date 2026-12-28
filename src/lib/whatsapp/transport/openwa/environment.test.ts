import { describe, expect, it } from 'vitest'
import { canRotateOpenWAGateway, isOpenWATestProject, testWorkerInvocationAllowed } from './environment'

const legacy = 'https://pqirsnfupofhulmewakq.supabase.co'
const test1 = 'https://lsfrjqeqranzicjdupxt.supabase.co'
const additional = 'https://another-test.supabase.co'

describe('shared TEST environment', () => {
  it('recognizes existing TEST databases with no extra setting and registers additional projects once', () => {
    expect(isOpenWATestProject(legacy, '')).toBe(true)
    expect(isOpenWATestProject(test1, '')).toBe(true)
    expect(isOpenWATestProject(additional, '')).toBe(false)
    expect(isOpenWATestProject(additional, ` https://other-test.supabase.co, ${additional}/ `)).toBe(true)
    expect(isOpenWATestProject('https://production.supabase.co', additional)).toBe(false)
  })

  it('preserves existing legacy gateway behavior; newer tests require the generic opt-in', () => {
    expect(canRotateOpenWAGateway(legacy, 'off')).toBe(true)
    expect(canRotateOpenWAGateway(test1, 'off')).toBe(false)
    expect(canRotateOpenWAGateway(test1, 'on')).toBe(true)
  })

  it.each([
    'http://lsfrjqeqranzicjdupxt.supabase.co',
    'https://lsfrjqeqranzicjdupxt.supabase.co:442',
    'https://lsfrjqeqranzicjdupxt.supabase.co.example.com',
    'https://user@lsfrjqeqranzicjdupxt.supabase.co',
    'https://lsfrjqeqranzicjdupxt.supabase.co/path',
    'https://lsfrjqeqranzicjdupxt.supabase.co/?',
    'https://*.supabase.co',
    'not a URL',
  ])('never admits malformed or ambiguous target %s', (url) => {
    expect(isOpenWATestProject(url, url)).toBe(false)
    expect(canRotateOpenWAGateway(url, 'on')).toBe(false)
  })

  it.each([test1, additional])('preserves worker acknowledgement for nonlegacy TEST %s', (url) => {
    const env = { NEXT_PUBLIC_SUPABASE_URL: url, WACRM_TEST_SUPABASE_URLS: additional }
    expect(testWorkerInvocationAllowed(env)).toBe(false)
    expect(testWorkerInvocationAllowed({ ...env, WACRM_TEST_WORKERS_ACK: 'I_ACCEPT_TEST_WHATSAPP_SENDS' })).toBe(true)
    expect(testWorkerInvocationAllowed({ ...env, NEXT_PUBLIC_SUPABASE_URL: 'https://production.supabase.co', WACRM_TEST_WORKERS_ACK: 'I_ACCEPT_TEST_WHATSAPP_SENDS' })).toBe(false)
  })
})
