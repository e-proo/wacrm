/** SOF-107C page-owned memory; no browser storage, database draft, or consent.
 * Each workspace belongs to one authenticated account/user/role mount.
 */
export type CoverageDraft={agentId:string;requestId:string;connectionId:string;contactIds:string[];attempts:number}
export type ManualSubmission={submissionId:string;revisionId:string;draft:CoverageDraft}
export type TaskReceipt={taskId:string;created:boolean}
type Pending={submission:ManualSubmission;inFlight:boolean}
type SchedulePending={submissionId:string;inFlight:boolean}
type Snapshot={draft:CoverageDraft;pending:Pending|null;receipt:TaskReceipt|null;schedulePending:SchedulePending|null;scheduleReceipt:string|null}
export type ScheduleSeed={agentId:string;sourceId:string;connectionId:string;contactIds:string[]}
export const emptyCoverageDraft=():CoverageDraft=>({agentId:'',requestId:'',connectionId:'',contactIds:[],attempts:1})
const copy=(draft:CoverageDraft):CoverageDraft=>({...draft,contactIds:[...draft.contactIds]})
export function coverageScheduleSeed(draft:CoverageDraft,canUseV2:boolean):ScheduleSeed|null{
  if(!canUseV2||!draft.agentId||!draft.requestId||!draft.connectionId||draft.connectionId==='latest'||
    draft.contactIds.length<1||draft.contactIds.length>20||new Set(draft.contactIds).size!==draft.contactIds.length)return null
  return {agentId:draft.agentId,sourceId:draft.requestId,connectionId:draft.connectionId,contactIds:[...draft.contactIds]}
}
export function createTaskDraftWorkspace(){
  let snapshot:Snapshot={draft:emptyCoverageDraft(),pending:null,receipt:null,schedulePending:null,scheduleReceipt:null}
  const listeners=new Set<()=>void>()
  function set(next:Snapshot){snapshot=next;for(const fn of listeners)fn()}
  return {
    getSnapshot:()=>snapshot,
    subscribe:(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn)}},
    saveDraft(draft:CoverageDraft){
      if(snapshot.pending)return
      set({...snapshot,draft:copy(draft)})
    },
    clearDraft(){
      if(snapshot.pending)return false
      set({...snapshot,draft:emptyCoverageDraft(),pending:null,receipt:null});return true
    },
    begin(submission:ManualSubmission){
      if(snapshot.pending||snapshot.schedulePending)return false
      set({...snapshot,draft:copy(submission.draft),receipt:null,pending:{submission:{...submission,draft:copy(submission.draft)},inFlight:true}})
      return true
    },
    uncertain(id:string){
      if(snapshot.pending?.submission.submissionId!==id)return
      set({...snapshot,pending:{...snapshot.pending,inFlight:false}})
    },
    reject(id:string){
      if(snapshot.pending?.submission.submissionId!==id||!snapshot.pending.inFlight)return false
      set({...snapshot,pending:null});return true
    },
    beginReconciliation(id:string){
      if(!snapshot.pending||snapshot.pending.inFlight||snapshot.pending.submission.submissionId!==id)return false
      set({...snapshot,pending:{...snapshot.pending,inFlight:true}});return true
    },
    confirm(id:string,receipt:TaskReceipt){
      if(snapshot.pending?.submission.submissionId!==id)return false
      set({...snapshot,draft:emptyCoverageDraft(),pending:null,receipt:{...receipt}});return true
    },
    beginSchedule(submissionId:string){
      if(snapshot.pending||snapshot.schedulePending)return false
      set({...snapshot,schedulePending:{submissionId,inFlight:true},scheduleReceipt:null});return true
    },
    uncertainSchedule(id:string){
      if(snapshot.schedulePending?.submissionId!==id)return
      set({...snapshot,schedulePending:{submissionId:id,inFlight:false}})
    },
    rejectSchedule(id:string){
      if(snapshot.schedulePending?.submissionId!==id||!snapshot.schedulePending.inFlight)return false
      set({...snapshot,schedulePending:null});return true
    },
    beginScheduleReconciliation(id:string){
      if(!snapshot.schedulePending||snapshot.schedulePending.inFlight||snapshot.schedulePending.submissionId!==id)return false
      set({...snapshot,schedulePending:{submissionId:id,inFlight:true}});return true
    },
    confirmSchedule(id:string,ruleId:string){
      if(snapshot.schedulePending?.submissionId!==id)return false
      set({...snapshot,schedulePending:null,scheduleReceipt:ruleId});return true
    },
  }
}
export type TaskDraftWorkspace=ReturnType<typeof createTaskDraftWorkspace>
