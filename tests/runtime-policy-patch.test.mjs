import test from 'node:test'
import assert from 'node:assert/strict'
import { parseRuntimePolicyPatch as parse } from '../src/lib/ai/runtime/runtime-policy-patch.ts'

test('partial patch preserves omitted fields, false, zero and explicit null', () => {
  assert.deepEqual(parse({multiAgentEnabled:false, dailyInputTokenBudget:0, dailyOutputTokenBudget:null}), {ok:true,patch:{multi_agent_enabled:false,daily_input_token_budget:0,daily_output_token_budget:null}})
  assert.deepEqual(parse({}),{ok:true,patch:{}})
})
for (const key of ['taskWorkerEnabled','task_worker_enabled','outboundTaskDeliveryEnabled','outbound_task_delivery_enabled','dailyMessageBudget','account_id','accountId','actor_id','updated_by','agent_task_trigger_max_pending','__proto__','constructor']) {
  test(`reject unauthorized field ${key}`,()=>assert.equal(parse(JSON.parse(`{"${key}":true}`)).ok,false))
}
for (const value of [null, [], 7, 'settings', true]) test(`reject malformed body ${JSON.stringify(value)}`,()=>assert.equal(parse(value).ok,false))
for (const value of [0,1001,1.5,'30',null]) test(`reject run limit ${value}`,()=>assert.equal(parse({maxRunsPerMinute:value}).ok,false))
for (const value of [-1,1.5,Number.MAX_SAFE_INTEGER+1,'5',true]) test(`reject budget ${value}`,()=>assert.equal(parse({dailyInputTokenBudget:value}).ok,false))
test('reject non-boolean fields',()=>assert.equal(parse({killSwitch:'false'}).ok,false))
test('accept exact run-limit bounds and safe budget',()=>{
  for(const n of [1,1000]) assert.deepEqual(parse({maxRunsPerMinute:n}),{ok:true,patch:{max_runs_per_minute:n}})
  assert.equal(parse({dailyInputTokenBudget:Number.MAX_SAFE_INTEGER}).ok,true)
})
