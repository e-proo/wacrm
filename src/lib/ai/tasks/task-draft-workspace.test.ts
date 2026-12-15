import {describe,it,expect} from 'vitest'
import {createTaskDraftWorkspace,coverageScheduleSeed,emptyCoverageDraft} from './task-draft-workspace'
const draft={agentId:'agent',requestId:'request',connectionId:'connection',contactIds:['b','a'],attempts:1}
describe('scoped task preparation and unknown outcome journal',()=>{
  it('retains draft across component navigation, but never shares another scope',()=>{
    const a=createTaskDraftWorkspace(),b=createTaskDraftWorkspace()
    a.saveDraft(draft);expect(a.getSnapshot().draft).toEqual(draft)
    expect(b.getSnapshot().draft).toEqual(emptyCoverageDraft())
    expect(Object.keys(a.getSnapshot().draft).sort()).toEqual(['agentId','attempts','connectionId','contactIds','requestId'])
  })
  it('locks any new submission, edit or discard until the original is confirmed',()=>{
    const a=createTaskDraftWorkspace()
    expect(a.begin({submissionId:'first',revisionId:'r1',draft})).toBe(true)
    a.uncertain('first');a.saveDraft({...draft,agentId:'another'})
    expect(a.clearDraft()).toBe(false)
    expect(a.begin({submissionId:'second',revisionId:'r2',draft})).toBe(false)
    expect(a.getSnapshot().pending?.submission.revisionId).toBe('r1')
    expect(a.beginReconciliation('first')).toBe(true)
    expect(a.beginReconciliation('first')).toBe(false)
    expect(a.confirm('wrong',{taskId:'task',created:true})).toBe(false)
    expect(a.confirm('first',{taskId:'task',created:true})).toBe(true)
    expect(a.getSnapshot().draft).toEqual(emptyCoverageDraft())
    expect(a.getSnapshot().pending).toBeNull()
  })
  it('holds schedule and manual submissions mutually exclusive across tabs',()=>{
    const a=createTaskDraftWorkspace();expect(a.beginSchedule('s1')).toBe(true);a.uncertainSchedule('s1')
    expect(a.beginSchedule('s2')).toBe(false);expect(a.begin({submissionId:'m1',revisionId:'r1',draft})).toBe(false)
    expect(a.beginScheduleReconciliation('s1')).toBe(true);expect(a.confirmSchedule('s1','rule')).toBe(true)
    expect(a.getSnapshot().scheduleReceipt).toBe('rule');expect(a.getSnapshot().schedulePending).toBeNull()
  })
  it('releases only a matching in-flight original rejection and preserves the draft',()=>{
    const a=createTaskDraftWorkspace();a.begin({submissionId:'m',revisionId:'r',draft})
    expect(a.reject('other')).toBe(false);expect(a.reject('m')).toBe(true)
    expect(a.getSnapshot().draft).toEqual(draft);expect(a.getSnapshot().pending).toBeNull()
    expect(a.beginSchedule('s')).toBe(true);expect(a.rejectSchedule('other')).toBe(false)
    expect(a.rejectSchedule('s')).toBe(true)
    expect(a.begin({submissionId:'m2',revisionId:'r',draft})).toBe(true)
    a.uncertain('m2');expect(a.reject('m2')).toBe(false)
  })
  it('copies only explicit V2 scope into the existing schedule editor',()=>{
    expect(coverageScheduleSeed(draft,true)).toEqual({agentId:'agent',sourceId:'request',connectionId:'connection',contactIds:['b','a']})
    expect(coverageScheduleSeed({...draft,connectionId:'latest'},true)).toBeNull()
    expect(coverageScheduleSeed(draft,false)).toBeNull()
    expect(coverageScheduleSeed({...draft,contactIds:['a','a']},true)).toBeNull()
  })
})
