import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import type {SupabaseClient} from '@supabase/supabase-js'
const stub=vi.hoisted(()=>({test:vi.fn(),scope:vi.fn()}))
vi.mock('@/lib/whatsapp/transport/guardrails',()=>({isOpenWATestProject:stub.test}))
vi.mock('./recipient-consent-evidence',()=>({resolveFrozenTaskConsentScope:stub.scope}))
import {previewNormalTestTaskStage} from './normal-test-stage'
const base={accountId:'account',contactId:'contact',conversationId:'conversation',connectionId:'connection',runId:'run'}
const scope={p_account:'account',p_contact:'contact',p_connection:'connection',p_channel:'channel',p_membership:'membership',p_identity_fingerprint:'fingerprint'}
const rpc=vi.fn()
const db={rpc} as unknown as SupabaseClient
beforeEach(()=>{
  vi.resetAllMocks();vi.stubEnv('WACRM_TEST_NORMAL_TASK_POLICY','true')
  stub.test.mockReturnValue(true);stub.scope.mockResolvedValue(scope)
  rpc.mockResolvedValue({data:'normal_test_scope_evidence_current',error:null})
})
afterEach(()=>vi.unstubAllEnvs())
describe('SOF-103 stage preview contract',()=>{
  it('defaults off and forbids other environments before DB work',async()=>{
    vi.stubEnv('WACRM_TEST_NORMAL_TASK_POLICY','')
    expect(await previewNormalTestTaskStage(db,{...base,stage:'reserve'})).toBe('normal_test_policy_not_enabled')
    vi.stubEnv('WACRM_TEST_NORMAL_TASK_POLICY','true');stub.test.mockReturnValue(false)
    expect(await previewNormalTestTaskStage(db,{...base,stage:'reserve'})).toBe('normal_test_policy_not_enabled')
    expect(rpc).not.toHaveBeenCalled()
  })
  it('recomputes evidence for every boundary including actual native dispatch',async()=>{
    await previewNormalTestTaskStage(db,{...base,stage:'reserve'})
    await previewNormalTestTaskStage(db,{...base,stage:'claim',reservationId:'reservation'})
    await previewNormalTestTaskStage(db,{...base,stage:'dispatch',reservationId:'reservation',workerId:'worker',actualRecipient:'123456789@lid'})
    expect(stub.scope).toHaveBeenCalledTimes(3)
    expect(stub.scope).toHaveBeenLastCalledWith(db,expect.objectContaining({actualRecipient:'123456789@lid'}))
    expect(rpc).toHaveBeenLastCalledWith('preview_agent_task_normal_test_stage',{
      ...scope,p_stage:'dispatch',p_run:'run',p_conversation:'conversation',p_reservation:'reservation',p_worker:'worker',
    })
    expect(JSON.stringify(rpc.mock.calls)).not.toContain('@lid')
  })
  it('never proceeds to SQL when current identity no longer matches',async()=>{
    stub.scope.mockResolvedValue('recipient_identity_unverified')
    expect(await previewNormalTestTaskStage(db,{...base,stage:'dispatch',reservationId:'reservation',workerId:'worker',actualRecipient:'wrong'})).toBe('recipient_identity_unverified')
    expect(rpc).not.toHaveBeenCalled()
  })
  it('preserves revoked evidence and rejects unrecognized positive responses',async()=>{
    rpc.mockResolvedValueOnce({data:'recipient_consent_revoked',error:null})
    expect(await previewNormalTestTaskStage(db,{...base,stage:'claim',reservationId:'reservation'})).toBe('recipient_consent_revoked')
    rpc.mockResolvedValueOnce({data:true,error:null})
    expect(await previewNormalTestTaskStage(db,{...base,stage:'reserve'})).toBe('recipient_consent_unavailable')
  })
})
