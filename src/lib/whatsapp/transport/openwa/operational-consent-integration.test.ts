import type { SupabaseClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { bindReviewedAutomatedOutboundFence, bindReviewedManualOutboundFence } from '../../outbound-policy-review-mode'
import { OPENWA_TEST_POLICY_V2, OPENWA_TEST_POLICY_V4 } from './test-operational-policy'
import { openWAPolicyTextDigest } from './approved-policy-catalog'
import { resolveOpenWATransport } from './adapter'
import { resolveOpenWAClient } from './credentials'
import { GuardedOpenWATransport, OpenWAPreDispatchDenied } from '../guardrails'
import type { WhatsAppSendWorkload, WhatsAppTransportSendRequest } from '../types'

vi.mock('./credentials', () => ({ resolveOpenWAClient: vi.fn() }))

const ACCOUNT = '11111111-1111-4111-8111-111111111111'
const CONNECTION = '22222222-2222-4222-8222-222222222222'
const EVENT = '33333333-3333-4333-8333-333333333333'
const VERSION = 'reviewed-policy-v1'
const DIGEST = 'a'.repeat(64)
const SESSION = 'openwa-session-123'

type SetupOpts = {
  /** The first admission succeeds but consent is revoked before the raw adapter. */
  revokeAfterPreflight?: boolean
  /** The first admission succeeds but the provider session is rotated. */
  rotateAfterPreflight?: boolean
  /** The first admission succeeds but requested connection activation is suspended. */
  suspendAfterPreflight?: boolean
  pausedAtGuard?: boolean
  v2?: boolean
  v4?: boolean
  grantAvailable?: boolean
  pilotEnabled?: boolean
  capReached?: boolean
}
function setup(options: SetupOpts = {}) {
  const terms = options.v4 ? OPENWA_TEST_POLICY_V4 : options.v2 ? OPENWA_TEST_POLICY_V2 : null
  const version = terms?.version ?? VERSION
  const digest = terms ? openWAPolicyTextDigest(terms) : DIGEST
  const consumedAttempts = new Set<string>()
  const sendText = vi.fn(async () => ({ providerMessageId: 'native-123', raw: { accepted: true } }))
  const sendMedia = vi.fn(async () => ({ providerMessageId: 'native-image', raw: { accepted: true } }))
  vi.mocked(resolveOpenWAClient).mockResolvedValue({
    credentials: {} as never,
    client: { sendText, sendMedia } as never,
  })
  let consentReads = 0
  const lookups: Array<{ table: string; filters: Record<string, unknown> }> = []
  const db = {
    rpc: vi.fn(async (name: string, _args?: Record<string, unknown>) => {
      if (name === 'check_openwa_pilot_admission') return { data: { allowed: false, reason: 'not_allowlisted' }, error: null }
      if (name === 'reserve_openwa_guardrail_send') {
        return { data: { allowed: !options.capReached, reason: options.capReached ? 'daily_cap' : null, wait_ms: 0 }, error: null }
      }
      if (name.startsWith('begin_reviewed_')) {
        const key = String(_args?.p_attempt_key)
        if (options.grantAvailable !== true || consumedAttempts.has(key)) return { data: false, error: null }
        consumedAttempts.add(key)
        return { data: true, error: null }
      }
      if (name === 'record_openwa_guardrail_outcome') {
        return { data: null, error: null }
      }
      throw Error('unexpected RPC: ' + name)
    }),
    from: vi.fn((table: string) => {
      const filters: Record<string, unknown> = {}
      const query = {
        select: vi.fn(() => query),
        eq: vi.fn((key: string, val: unknown) => { filters[key] = val; return query }),
        is: vi.fn((key: string, val: unknown) => { filters[key] = val; return query }),
        maybeSingle: vi.fn(async () => {
          lookups.push({ table, filters: { ...filters } })
          if (table === 'whatsapp_connection_guardrails') {
            return { data: { manual_paused: options.pausedAtGuard ?? false, pilot_enabled: options.pilotEnabled, circuit_open_until: null }, error: null }
          }
          if (table === 'whatsapp_connections') {
            return { data: {
              id: CONNECTION, account_id: ACCOUNT, provider: 'openwa',
              status: 'ready',
              session_id: options.rotateAfterPreflight && consentReads > 1 ? 'new-session' : SESSION,
            }, error: null }
          }
          if (table === 'whatsapp_openwa_policy_versions') {
            return { data: { version, digest }, error: null }
          }
          if (table === 'whatsapp_openwa_consent_state') {
            consentReads++
            return { data: options.revokeAfterPreflight && consentReads > 1
              ? { status: 'revoked', policy_version: version, policy_digest: digest, accepted_event_id: EVENT }
              : { status: 'accepted', policy_version: version, policy_digest: digest, accepted_event_id: EVENT },
              error: null }
          }
          if (table === 'whatsapp_openwa_activation_state') {
            return { data: options.suspendAfterPreflight && consentReads > 1
              ? { status: 'suspended', consent_event_id: null }
              : { status: 'enabled', consent_event_id: EVENT }, error: null }
          }
          if (table === 'whatsapp_openwa_consent_audit') {
            return { data: { action: 'accept', policy_version: version, policy_digest: digest }, error: null }
          }
          throw Error('unexpected table ' + table)
        }),
      }
      return query
    }),
  }
  return { db: db as unknown as SupabaseClient, rpc: db.rpc, lookups, sendText, sendMedia,
    get consentReads() { return consentReads } }
}

const request = (workload: WhatsAppSendWorkload, content: WhatsAppTransportSendRequest['content'] = {
  kind: 'text', text: 'W07 synthetic message',
}): WhatsAppTransportSendRequest => ({
  accountId: ACCOUNT, connectionId: CONNECTION, recipient: '967700000001',
  idempotencyKey: 'immutable-reservation-id-123', workload, content,
})
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://non-test-project.supabase.co')
  vi.stubEnv('OPENWA_PILOT_MODE', 'off')
  vi.stubEnv('WACRM_OPENWA_PRODUCTION_RELEASE_ENABLED', 'true')
})
afterEach(() => vi.unstubAllEnvs())

const allWorkloads = {
  manual: 'manual', automation: 'automation', broadcast: 'broadcast', agent: 'agent', api: 'api',
} satisfies { [K in WhatsAppSendWorkload]: K }

describe('All-paths policy review: existing outbound safety baseline (no live sending)', () => {
  // Broad synthetic fixture: this is NOT the deployed TEST V2 policy and must
  // never be used to infer that a workload is enabled on a real account.
  const scenarios = [
    { name: 'owner consent revoked', options: { revokeAfterPreflight: true }, denialReason: 'operational_consent_required' },
    { name: 'session activation suspended', options: { suspendAfterPreflight: true }, denialReason: 'operational_activation_suspended' },
    { name: 'session rotated', options: { rotateAfterPreflight: true }, denialReason: 'operational_connection_not_ready' },
    { name: 'emergency stop', options: { pausedAtGuard: true }, denialReason: undefined },
    { name: 'daily cap reached', options: { capReached: true }, denialReason: undefined },
  ] satisfies Array<{ name: string; options: SetupOpts; denialReason?: string }>

  it.each(Object.values(allWorkloads).flatMap(workload => scenarios.map(s => ({ workload, ...s }))))(
    '$workload cannot send after $name with Pilot off',
    async ({ workload, options, denialReason }) => {
      const t = setup({ ...options, pilotEnabled: false })
      const raw = await resolveOpenWATransport(t.db, ACCOUNT, CONNECTION)
      await expect(new GuardedOpenWATransport(t.db, raw.transport).send(request(workload)))
        .rejects.toMatchObject({
          code: 'connection_restricted', providerDispatchAttempted: false,
          ...(denialReason ? { denialReason } : {}),
        })
      expect(t.sendText).not.toHaveBeenCalled()
      expect(t.sendMedia).not.toHaveBeenCalled()
      expect(t.rpc.mock.calls.map(([name]) => name)).toEqual(['reserve_openwa_guardrail_send'])
    },
  )
})

describe('W07-04 actual guarded adapter entry and last-chance provider-bound admission', () => {
  it.each(['manual','automation','broadcast','agent','api'] as WhatsAppSendWorkload[])(
    'checks %s workload before reservation and again before sending, without changing idempotency',
    async (workload) => {
      const t = setup()
      const raw = await resolveOpenWATransport(t.db, ACCOUNT, CONNECTION)
      const transport = new GuardedOpenWATransport(t.db, raw.transport)
      const result = await transport.send(request(workload))
      expect(result.provider).toBe('openwa')
      expect(result.providerMessageId).toBe('native-123')
      expect(t.sendText).toHaveBeenCalledTimes(1)
      expect(t.sendText).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: SESSION, idempotencyKey: 'immutable-reservation-id-123' }),
        'immutable-reservation-id-123',
      )
      expect(t.consentReads).toBe(2)
      expect(t.rpc.mock.calls.map(([name]) => name)).toEqual([
        'reserve_openwa_guardrail_send', 'record_openwa_guardrail_outcome',
      ])
      const reserved = t.rpc.mock.calls[0][1] as Record<string, unknown>
      expect(reserved.p_account_id).toBe(ACCOUNT)
      expect(reserved.p_connection_id).toBe(CONNECTION)
      expect(reserved.p_workload).toBe(workload)
      expect(JSON.stringify(reserved)).not.toContain('967700000001')
    },
  )

  it.each([
    { pilotEnabled:false, allow:true },
    { pilotEnabled:true, allow:false },
  ])('v2 manual send with Pilot=$pilotEnabled and no recipient grant', async ({pilotEnabled,allow}) => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://lsfrjqeqranzicjdupxt.supabase.co')
    const t = setup({v2:true,pilotEnabled})
    const raw = await resolveOpenWATransport(t.db, ACCOUNT, CONNECTION)
    const transport = new GuardedOpenWATransport(t.db, raw.transport)
    if (allow) {
      await expect(transport.send(request('manual'))).resolves.toMatchObject({providerMessageId:'native-123'})
      expect(t.rpc.mock.calls.map(([name])=>name)).toEqual(['reserve_openwa_guardrail_send','record_openwa_guardrail_outcome'])
      expect(t.sendText).toHaveBeenCalledTimes(1)
    } else {
      await expect(transport.send(request('manual'))).rejects.toMatchObject({denialReason:'pilot_recipient_not_allowlisted',providerDispatchAttempted:false})
      expect(t.rpc.mock.calls.map(([name])=>name)).toEqual(['check_openwa_pilot_admission'])
      expect(t.sendText).not.toHaveBeenCalled()
    }
    expect(t.lookups.some(x=>x.table==='whatsapp_openwa_pilot_allowlist')).toBe(false)
  })

  it.each([{pausedAtGuard:true},{capReached:true}])('v2 with Pilot off keeps guardrails: %j', async opts => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://lsfrjqeqranzicjdupxt.supabase.co')
    const t = setup({v2:true,pilotEnabled:false,...opts})
    const raw = await resolveOpenWATransport(t.db, ACCOUNT, CONNECTION)
    await expect(new GuardedOpenWATransport(t.db, raw.transport).send(request('manual'))).rejects.toMatchObject({
      code:'connection_restricted',providerDispatchAttempted:false,
    })
    expect(t.sendText).not.toHaveBeenCalled()
  })

  it.each(['api','agent','automation','broadcast'] as const)('v2 with Pilot off still refuses the %s workload', async (workload) => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://lsfrjqeqranzicjdupxt.supabase.co')
    const t = setup({v2:true,pilotEnabled:false})
    const raw = await resolveOpenWATransport(t.db, ACCOUNT, CONNECTION)
    await expect(new GuardedOpenWATransport(t.db, raw.transport).send(request(workload))).rejects.toMatchObject({
      denialReason:'operational_test_policy_manual_only',providerDispatchAttempted:false,
    })
    expect(t.sendText).not.toHaveBeenCalled()
    expect(t.rpc).not.toHaveBeenCalled()
  })

  it('preserves media send through identical guarded provider admission', async () => {
    const t = setup()
    const raw = await resolveOpenWATransport(t.db, ACCOUNT, CONNECTION)
    const transport = new GuardedOpenWATransport(t.db, raw.transport)
    const result = await transport.send(request('manual', {
      kind: 'media', mediaKind: 'image', link: 'https://example.org/test-image.png', caption: 'test',
    }))
    expect(result.providerMessageId).toBe('native-image')
    expect(t.sendText).not.toHaveBeenCalled()
    expect(t.sendMedia).toHaveBeenCalledTimes(1)
    expect(t.consentReads).toBe(2)
  })

  it('blocks before guardrail reservation when production release is not authorized', async () => {
    vi.stubEnv('WACRM_OPENWA_PRODUCTION_RELEASE_ENABLED', '')
    const t = setup()
    const raw = await resolveOpenWATransport(t.db, ACCOUNT, CONNECTION)
    const transport = new GuardedOpenWATransport(t.db, raw.transport)
    await expect(transport.send(request('agent'))).rejects.toMatchObject({
      providerDispatchAttempted: false, denialReason: 'operational_release_disabled',
    })
    expect(t.rpc).not.toHaveBeenCalled()
    expect(t.sendText).not.toHaveBeenCalled()
    expect(t.consentReads).toBe(0)
  })

  it('revocation during an in-flight reserved send is caught by the raw adapter and never recorded as provider failure', async () => {
    const t = setup({ revokeAfterPreflight: true })
    const raw = await resolveOpenWATransport(t.db, ACCOUNT, CONNECTION)
    const transport = new GuardedOpenWATransport(t.db, raw.transport)
    const error = await transport.send(request('broadcast')).then(() => null, (e: unknown) => e)
    expect(error).toBeInstanceOf(OpenWAPreDispatchDenied)
    expect(error).toMatchObject({
      denialReason: 'operational_consent_required', providerDispatchAttempted: false,
    })
    expect(t.consentReads).toBe(2)
    expect(t.rpc.mock.calls.map(([name]) => name)).toEqual(['reserve_openwa_guardrail_send'])
    expect(t.sendText).not.toHaveBeenCalled()
  })

  it.each([
    { change: 'session rotation', opts: { rotateAfterPreflight: true }, reason: 'operational_connection_not_ready' },
    { change: 'activation suspension', opts: { suspendAfterPreflight: true }, reason: 'operational_activation_suspended' },
  ])('blocks $change at last provider boundary', async ({ opts, reason }) => {
    const t = setup(opts)
    const raw = await resolveOpenWATransport(t.db, ACCOUNT, CONNECTION)
    const transport = new GuardedOpenWATransport(t.db, raw.transport)
    await expect(transport.send(request('automation'))).rejects.toMatchObject({
      providerDispatchAttempted: false, denialReason: reason,
    })
    expect(t.sendText).not.toHaveBeenCalled()
    expect(t.rpc.mock.calls.map(([name]) => name)).toEqual(['reserve_openwa_guardrail_send'])
  })

  it('honors the emergency STOP even with zero pacing wait and an approved operational policy', async () => {
    const t = setup({ pausedAtGuard: true })
    const raw = await resolveOpenWATransport(t.db, ACCOUNT, CONNECTION)
    const transport = new GuardedOpenWATransport(t.db, raw.transport)
    const result = await transport.send(request('broadcast')).then(() => null, (e: unknown) => e)
    expect(result).toMatchObject({ code: 'connection_restricted', providerDispatchAttempted: false })
    expect(t.rpc.mock.calls.map(([name]) => name)).toEqual(['reserve_openwa_guardrail_send'])
    expect(t.sendText).not.toHaveBeenCalled()
  })

  it('protects direct raw adapter calls from bypassing the guarded router wrapper', async () => {
    vi.stubEnv('WACRM_OPENWA_PRODUCTION_RELEASE_ENABLED', '')
    const t = setup()
    const raw = await resolveOpenWATransport(t.db, ACCOUNT, CONNECTION)
    await expect(raw.transport.send(request('manual'))).rejects.toMatchObject({
      denialReason: 'operational_release_disabled', providerDispatchAttempted: false,
    })
    expect(t.sendText).not.toHaveBeenCalled()
    expect(t.rpc).not.toHaveBeenCalled()
  })
})

describe('W07 V4: exact reviewed authority at the actual OpenWA adapter', () => {
  const testURL = 'https://lsfrjqeqranzicjdupxt.supabase.co'
  const automatedCases = [
    ['agent', 'agent', 'agent'],
    ['scheduled', 'agent', 'scheduled'],
    ['automation', 'automation', 'automation'],
    ['broadcast', 'broadcast', 'campaign'],
    ['campaign', 'broadcast', 'campaign'],
    ['api', 'api', 'api'],
  ] as const
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', testURL)
    vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', 'true')
  })

  it.each(automatedCases)('validates and consumes %s via its own exact RPC before fake provider I/O', async (path, workload, rpcPath) => {
    const t = setup({v4: true, pilotEnabled: false, grantAvailable: true})
    const raw = await resolveOpenWATransport(t.db, ACCOUNT, CONNECTION)
    const transport = new GuardedOpenWATransport(t.db, raw.transport)
    const wire = request(workload)
    const bind = () => ({
      ...wire,
      beforeProviderDispatch: bindReviewedAutomatedOutboundFence(t.db, path, 'openwa', wire, EVENT),
    })

    await expect(transport.send(wire)).rejects.toMatchObject({providerDispatchAttempted: false})
    expect(t.rpc).not.toHaveBeenCalled()
    expect(t.sendText).not.toHaveBeenCalled()

    await expect(transport.send(bind())).resolves.toMatchObject({providerMessageId: 'native-123'})
    expect(t.rpc).toHaveBeenCalledWith(`begin_reviewed_${rpcPath}_outbound_attempt_v1`, expect.objectContaining({
      p_path: path, p_approval_id: EVENT, p_account_id: ACCOUNT, p_connection_id: CONNECTION,
      p_provider: 'openwa', p_recipient: wire.recipient, p_attempt_key: wire.idempotencyKey,
      p_payload_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    }))
    // A fresh closure is not fresh authority. The fake DB models the durable
    // finalizer refusing the already-consumed exact attempt.
    await expect(transport.send(bind())).rejects.toMatchObject({providerDispatchAttempted: false})
    expect(t.sendText).toHaveBeenCalledTimes(1)
  })

  it('does not fall back to V2 or legacy when review is switched off', async () => {
    vi.stubEnv('WACRM_OUTBOUND_POLICY_REVIEW', '')
    const t = setup({v4: true, pilotEnabled: false})
    const raw = await resolveOpenWATransport(t.db, ACCOUNT, CONNECTION)
    await expect(new GuardedOpenWATransport(t.db, raw.transport).send(request('manual')))
      .rejects.toMatchObject({denialReason: 'operational_test_exact_review_required'})
    expect(t.rpc).not.toHaveBeenCalled()
    expect(t.sendText).not.toHaveBeenCalled()
  })

  it('continues to enforce the route checks for manual sends without a second Pilot list', async () => {
    const t = setup({v4: true, pilotEnabled: false})
    const raw = await resolveOpenWATransport(t.db, ACCOUNT, CONNECTION)
    const transport = new GuardedOpenWATransport(t.db, raw.transport)
    const wire = request('manual')
    const verify = vi.fn(async () => {})
    await expect(transport.send({
      ...wire, beforeProviderDispatch: bindReviewedManualOutboundFence('openwa', wire, verify),
    })).resolves.toMatchObject({providerMessageId: 'native-123'})
    expect(verify).toHaveBeenCalledOnce()
    expect(t.sendText).toHaveBeenCalledOnce()
    expect(t.rpc.mock.calls.map(([name]) => name)).toEqual(['reserve_openwa_guardrail_send', 'record_openwa_guardrail_outcome'])
  })

  it('does not send when owner consent is withdrawn after capacity reservation', async () => {
    const t = setup({v4: true, pilotEnabled: false, grantAvailable: true, revokeAfterPreflight: true})
    const raw = await resolveOpenWATransport(t.db, ACCOUNT, CONNECTION)
    const wire = request('agent')
    await expect(new GuardedOpenWATransport(t.db, raw.transport).send({
      ...wire, beforeProviderDispatch: bindReviewedAutomatedOutboundFence(t.db, 'agent', 'openwa', wire, EVENT),
    })).rejects.toMatchObject({denialReason: 'operational_consent_required'})
    expect(t.rpc.mock.calls.map(([name]) => name)).toEqual(['reserve_openwa_guardrail_send'])
    expect(t.sendText).not.toHaveBeenCalled()
  })
})
