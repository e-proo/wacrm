/** Only an explicit server response before the create RPC can unlock the
 * ORIGINAL request. HTTP status alone, timeout, receipt absence or malformed
 * response is never proof of a rejected request. No automatic POST retry.
 */
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
export function submissionRejection(submissionId:unknown){
  return typeof submissionId==='string'&&uuid.test(submissionId)
    ? {submissionOutcome:'rejected_before_write' as const,submissionId}: {}
}
export async function readSubmissionRejection(response:Response,submissionId:string):Promise<boolean>{
  if(response.status<400||response.status>=500)return false
  try{
    const value:unknown=await response.clone().json()
    if(!value||typeof value!=='object'||Array.isArray(value))return false
    const body=value as Record<string,unknown>
    return body.submissionOutcome==='rejected_before_write'&&body.submissionId===submissionId&&uuid.test(submissionId)
  }catch{return false}
}
