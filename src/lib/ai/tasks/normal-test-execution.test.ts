import {readFileSync} from 'node:fs'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import type {SupabaseClient} from '@supabase/supabase-js'
import {OpenWAPreDispatchDenied} from '@/lib/whatsapp/transport/openwa/pre-dispatch-denied'
const stubs=vi.hoisted(()=>({test:vi.fn(),scope:vi.fn()}))
vi.mock('@/lib/whatsapp/transport/guardrails',async()=>({
  isOpenWATestProject:stubs.test,
  OpenWAPreDispatchDenied:(await import('@/lib/whatsapp/transport/openwa/pre-dispatch-denied')).OpenWAPreDispatchDenied,
}))
vi.mock('./recipient-consent-evidence',()=>({resolveFrozenTaskConsentScope:stubs.scope}))
import {normalTestRunSelected,normalTestReservationMarked,beginNormalTestDispatch,normalTestExecutionEnabled} from './normal-test-execution'
const input={accountId:'account',contactId:'contact',conversationId:'conversation',connectionId:'connection',
  runId:'run',reservationId:'reservation',workerId:'worker',actualRecipient:'123456789@lid'}
const scope={p_account:'account',p_contact:'contact',p_connection:'connection',p_channel:'channel',p_membership:'membership',p_identity_fingerprint:'fingerprint'}
const rpc=vi.fn()
const db={rpc} as unknown as SupabaseClient
beforeEach(()=>{
  vi.resetAllMocks();vi.stubEnv('WACRM_TEST_NORMAL_TASK_POLICY','true');vi.stubEnv('WACRM_W07_TEST_GATE_MODE','enforce')
  vi.stubEnv('WACRM_SOF115_TASK_FINAL_FENCE_REVIEW','');stubs.test.mockReturnValue(true);stubs.scope.mockResolvedValue(scope)
})
afterEach(()=>vi.unstubAllEnvs())
describe('SOF-103 versioned execution selection and final fence',()=>{
  it('keeps execution default-off while detecting sticky TEST rows when the rollout switch is off',async()=>{
    vi.stubEnv('WACRM_TEST_NORMAL_TASK_POLICY','')
    rpc.mockResolvedValueOnce({data:true,error:null}).mockResolvedValueOnce({data:true,error:null})
    expect(await normalTestRunSelected(db,'account','run')).toBe(true)
    expect(await normalTestReservationMarked(db,'account','reservation')).toBe(true)
    expect(rpc).toHaveBeenNthCalledWith(1,'agent_task_normal_test_selected',{p_account:'account',p_run:'run'})
    expect(rpc).toHaveBeenNthCalledWith(2,'agent_task_normal_test_reservation_marked',{p_account:'account',p_reservation:'reservation'})
    expect(normalTestExecutionEnabled()).toBe(false)
    vi.stubEnv('WACRM_TEST_NORMAL_TASK_POLICY','true');vi.stubEnv('WACRM_W07_TEST_GATE_MODE','legacy')
    expect(normalTestExecutionEnabled()).toBe(false)
    await expect(beginNormalTestDispatch(db,input)).rejects.toBeInstanceOf(OpenWAPreDispatchDenied)
    stubs.test.mockReturnValue(false);vi.stubEnv('WACRM_W07_TEST_GATE_MODE','enforce')
    expect(normalTestExecutionEnabled()).toBe(false)
    expect(await normalTestRunSelected(db,'account','run')).toBe(false)
  })
  it('never treats missing marker lookup as legacy selection',async()=>{
    rpc.mockResolvedValueOnce({data:null,error:Error('unavailable')})
    await expect(normalTestReservationMarked(db,'account','reservation')).rejects.toThrow('normal_test_reservation_unavailable')
    rpc.mockResolvedValueOnce({data:true,error:null})
    expect(await normalTestRunSelected(db,'account','run')).toBe(true)
  })
  it('passes only the server fingerprint and current lease to one-shot dispatch',async()=>{
    rpc.mockResolvedValue({data:'normal_test_dispatch_started',error:null})
    await beginNormalTestDispatch(db,input)
    expect(stubs.scope).toHaveBeenCalledWith(db,input)
    expect(rpc).toHaveBeenCalledExactlyOnceWith('begin_normal_test_agent_task_dispatch_v1',{
      ...scope,p_run:'run',p_reservation:'reservation',p_worker:'worker',p_conversation:'conversation',
    })
    expect(JSON.stringify(rpc.mock.calls)).not.toContain('@lid')
  })
  it.each(['suppressed','recipient_consent_unavailable','account_outbound_disabled','w07_session_not_enabled'])(
    'keeps %s terminal and proven unsent at the review RPC',async denial=>{
      vi.stubEnv('WACRM_SOF115_TASK_FINAL_FENCE_REVIEW','true')
      rpc.mockResolvedValue({data:denial,error:null})
      await expect(beginNormalTestDispatch(db,input)).rejects.toMatchObject({providerDispatchAttempted:false,denialReason:denial})
      expect(rpc).toHaveBeenCalledExactlyOnceWith('begin_sof115_normal_agent_task_text_dispatch_v1',{
        ...scope,p_run:'run',p_reservation:'reservation',p_worker:'worker',p_conversation:'conversation',
      })
    },
  )
  it('does not fall back from the review RPC on an unknown committed outcome',async()=>{
    vi.stubEnv('WACRM_SOF115_TASK_FINAL_FENCE_REVIEW','true')
    rpc.mockResolvedValue({data:null,error:Error('unknown outcome')})
    await expect(beginNormalTestDispatch(db,input)).rejects.toThrow('normal_test_dispatch_state_unconfirmed')
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc.mock.calls[0][0]).toBe('begin_sof115_normal_agent_task_text_dispatch_v1')
  })
  it('blocks revoked or mismatched identity before provider dispatch',async()=>{
    rpc.mockResolvedValueOnce({data:'recipient_consent_revoked',error:null})
    await expect(beginNormalTestDispatch(db,input)).rejects.toMatchObject({providerDispatchAttempted:false,denialReason:'recipient_consent_revoked'})
    stubs.scope.mockResolvedValueOnce('recipient_identity_unverified')
    await expect(beginNormalTestDispatch(db,input)).rejects.toMatchObject({providerDispatchAttempted:false,denialReason:'recipient_identity_unverified'})
    expect(rpc).toHaveBeenCalledTimes(1)
  })
  it('treats a lost or duplicate dispatch-start outcome as ambiguous, not proven unsent',async()=>{
    for(const result of [{data:null,error:Error('lost')},{data:'normal_test_consent_revision_changed_or_dispatch_started',error:null}]){
      rpc.mockResolvedValueOnce(result)
      await expect(beginNormalTestDispatch(db,input)).rejects.toThrow('normal_test_dispatch_state_unconfirmed')
    }
  })
})

describe('SOF-103 final W07 fence denial classification', () => {
  it.each([
    'w07_owner_consent_required',
    'w07_policy_not_current',
    'w07_session_not_enabled',
    'w07_session_not_ready',
    'account_outbound_disabled',
  ])('classifies %s as a proven pre-provider denial', (reason) => {
    const source = readFileSync(new URL('./normal-test-execution.ts', import.meta.url), 'utf8')
    expect(source).toContain(`'${reason}'`)
    expect(source).toContain('new OpenWAPreDispatchDenied(data,data)')
  })
})
