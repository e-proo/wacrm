import {describe,it,expect} from 'vitest'
import {submissionRejection,readSubmissionRejection} from './submission-outcome'
const id='11111111-1111-4111-8111-111111111111'
const res=(status:number,value:unknown)=>new Response(JSON.stringify(value),{status})
describe('explicit pre-write rejection',()=>{
  it('requires an exact valid submission ID and explicit 4xx response',async()=>{
    expect(submissionRejection(null)).toEqual({})
    expect(await readSubmissionRejection(res(409,submissionRejection(id)),id)).toBe(true)
    expect(await readSubmissionRejection(res(409,submissionRejection('22222222-2222-4222-8222-222222222222')),id)).toBe(false)
    expect(await readSubmissionRejection(res(500,submissionRejection(id)),id)).toBe(false)
    expect(await readSubmissionRejection(res(409,{code:'CONFLICT'}),id)).toBe(false)
    expect(await readSubmissionRejection(res(400,null),id)).toBe(false)
    expect(await readSubmissionRejection(new Response('bad',{status:400}),id)).toBe(false)
  })
  it('does not consume original response',async()=>{
    const r=res(400,submissionRejection(id));await readSubmissionRejection(r,id)
    expect(await r.json()).toEqual(submissionRejection(id))
  })
})
