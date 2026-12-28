'use client'
import {useState,useEffect,useRef} from 'react'
import {Button} from '@/components/ui/button'
import {Card,CardHeader,CardTitle,CardContent} from '@/components/ui/card'

const labels:Record<string,string>={
 task_not_found:'المهمة غير متاحة',task_not_bounded:'المهمة لا تطابق نطاق TEST المحدود',
 owner_required:'المراجعة متاحة لمالك الحساب فقط',review_editor_disabled:'تسجيل قرار المالك غير مفعّل',
 stop_and_drain_required:'أوقف العامل وانتظر تسوية الحجوزات أولًا',session_restricted:'الجلسة غير جاهزة للنطاق المستقل',
 w07_policy_not_approved:'سياسة تشغيل OpenWA تحتاج اعتمادًا رسميًا',w07_owner_required:'موافقة مالك الحساب على سياسة التشغيل غير مسجلة',
 w07_session_required:'تفعيل الجلسة وفق سياسة التشغيل غير مسجل',target_not_materialized:'لم يثبت المستهدف التنفيذي بعد',
 recipient_evidence_required:'موافقة المستلم السارية غير متوفرة',recipient_identity_unverified:'هوية المستلم غير موثّقة',
 review_changed:'تغيّرت حالة المراجعة؛ حدّث البيانات قبل الموافقة',review_not_recorded:'لم يُؤكد تسجيل القرار؛ حدّث الحالة',
 review_unavailable:'تعذّر التحقق من الجاهزية',
}
type Review={summary:{taskId:string;contactId:string;name:string|null;phone:string|null;connectionName:string;maxTargets:number;maxAttempts:number};blockers:string[];reviewToken:string|null;sendAuthorized:false}
export function AgentTaskOwnerScopeReview({taskId,contactId}:{taskId:string;contactId:string}){
 const [open,setOpen]=useState(false),[review,setReview]=useState<Review|null>(null),[confirmed,setConfirmed]=useState(false)
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[receipt,setReceipt]=useState('')
 const requestId=useRef<string|null>(null)
 const abort=useRef<AbortController|null>(null)
 const endpoint='/api/agent-tasks/'+encodeURIComponent(taskId)+'/owner-scope'
 useEffect(()=>()=>abort.current?.abort(),[])
 async function load(){
  abort.current?.abort();const controller=new AbortController();abort.current=controller
  setOpen(true);setBusy(true);setReview(null);setConfirmed(false);setError('');setReceipt('');requestId.current=null
  try{
   const res=await fetch(endpoint+'?contactId='+encodeURIComponent(contactId),{cache:'no-store',signal:controller.signal})
   const data=await res.json();if(controller.signal.aborted)return
   if(!res.ok)throw Error(labels[data.code]??'تعذّر فحص نطاق المالك')
   setReview(data)
  }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:labels.review_unavailable)}
  finally{if(!controller.signal.aborted)setBusy(false)}
 }
 async function record(){
  if(!review?.reviewToken||!confirmed||busy||review.blockers.length)return
  setBusy(true);setError('');requestId.current??=crypto.randomUUID()
  try{
   const res=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
    contactId,requestId:requestId.current,reviewToken:review.reviewToken,confirmed:true})})
   const data=await res.json()
   if(!res.ok||data.recorded!==true)throw Error(labels[data.code]??'تعذّر تأكيد التسجيل؛ لا تعاود الإرسال')
   setReceipt('سُجل قرار المالك للمراجعة. لا يُفعّل النطاق ولا يبدأ العامل أو الإرسال.')
   setReview(null);setConfirmed(false)
  }catch(e){setError(e instanceof Error?e.message:labels.review_unavailable)}
  finally{setBusy(false)}
 }
 return <Card className="mt-2">
  <CardHeader><div className="flex flex-wrap items-center justify-between gap-2">
   <CardTitle className="text-xs">اعتماد النطاق المحدود — مالك الحساب</CardTitle>
   <Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>void load()}>{busy?'جارٍ التحقق...':open?'تحديث المراجعة':'مراجعة النطاق'}</Button>
  </div></CardHeader>
  {open?<CardContent className="space-y-3 text-sm">
   <p className="text-xs text-muted-foreground">قرار محدود لمستهدف واحد ولمدة لا تتجاوز ساعة. لا يمنح إذن إرسال، ولا يغيّر Pilot أو حالة العامل.</p>
   {error?<p role="alert" className="text-destructive break-words">{error}</p>:null}
   {receipt?<p role="status" className="rounded-md border p-2">{receipt}</p>:null}
   {review?<><dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
     <div><dt className="text-xs text-muted-foreground">المستهدف</dt><dd className="break-words">{review.summary.name||'جهة اتصال'} · <bdi>{review.summary.phone}</bdi></dd></div>
     <div><dt className="text-xs text-muted-foreground">الجلسة</dt><dd className="break-words">{review.summary.connectionName}</dd></div>
     <div><dt className="text-xs text-muted-foreground">المهمة</dt><dd><bdi>{review.summary.taskId.slice(0,8)}</bdi></dd></div>
     <div><dt className="text-xs text-muted-foreground">الحد</dt><dd>محاولة واحدة لكل مستهدف</dd></div>
   </dl>
   {review.blockers.length?<div className="rounded-md border p-3"><p className="font-medium">متطلبات غير مكتملة</p><ul className="list-disc ps-5 text-xs space-y-1">{review.blockers.map(x=><li key={x}>{labels[x]??'يلزم التحقق من الحالة'}</li>)}</ul></div>:
   review.reviewToken?<><label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/><span>أراجع المستهدف والجلسة الظاهرين وأوافق على تسجيل قرار النطاق المحدود للمراجعة فقط.</span></label>
   <Button type="button" disabled={!confirmed||busy} onClick={()=>void record()}>تسجيل قرار المالك</Button></>:null}</>:null}
  </CardContent>:null}
 </Card>
}
