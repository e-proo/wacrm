'use client'

import {useState,useEffect} from 'react'
import {Button} from '@/components/ui/button'
import {Card,CardContent,CardHeader,CardTitle} from '@/components/ui/card'

type Status={reason:string;revision:number|null}
const labels:Record<string,string>={
  recipient_consent_required:'لا توجد موافقة مسجلة',
  recipient_consent_expired:'انتهت صلاحية الموافقة',
  recipient_consent_revoked:'أُلغيت الموافقة',
  recipient_consent_evidence_current:'موافقة مسجلة وسارية',
  recipient_identity_unverified:'يلزم التحقق من هوية المستهدف في Inbox على الجلسة المختارة',
  recipient_consent_unavailable:'تعذّر فحص الموافقة؛ لا تفترض أنها صالحة',
  normal_test_editor_disabled:'تسجيل الموافقات المستقلة غير مفعّل على هذه البيئة',
  recipient_thread_open_disabled:'فتح المحادثة من هذه البيئة غير مفعّل',
  recipient_thread_open_failed:'تعذّر تهيئة المحادثة؛ تحقق من الجلسة والهوية',
  consent_write_rejected:'تعذّر حفظ الموافقة؛ أعد فحص حالتها',
}

export function AgentTaskRecipientConsentEditor({contactIds,connectionId,disabled=false,onMutation}:{
  contactIds:readonly string[];connectionId:string;disabled?:boolean;onMutation?:(active:boolean)=>void
}) {
  const [open,setOpen]=useState(false)
  const [contacts,setContacts]=useState<Array<{id:string;name:string|null;phone:string}>>([])
  const [contactId,setContactId]=useState('')
  const [status,setStatus]=useState<Status|null>(null)
  const [error,setError]=useState('')
  const [confirmed,setConfirmed]=useState(false)
  const [canPrepare,setCanPrepare]=useState(false)
  const [notice,setNotice]=useState('')
  const [busy,setBusy]=useState(false)
  const [refresh,setRefresh]=useState(0)
  const key=contactIds.join(',')
  useEffect(()=>{
    if(!open||!key)return
    const abort=new AbortController()
    void fetch('/api/agent-tasks/contacts?contactIds='+encodeURIComponent(key),{cache:'no-store',signal:abort.signal})
      .then(async res=>{
        if(!res.ok)throw Error()
        const value=await res.json()
        if(!abort.signal.aborted) setContacts(Array.isArray(value.contacts)?value.contacts:[])
      }).catch(()=>{if(!abort.signal.aborted)setError('تعذّر تحميل المستهدفين')})
    return ()=>abort.abort()
  },[open,key])
  useEffect(()=>{
    if(!open||!contactId)return
    const abort=new AbortController()
    const query=new URLSearchParams({contactId,connectionId})
    void fetch('/api/agent-tasks/recipient-consent?'+query,{cache:'no-store',signal:abort.signal})
      .then(async res=>{
        const value=await res.json()
        if(abort.signal.aborted)return
        if(!res.ok){setStatus(null);setCanPrepare(value.code==='recipient_identity_unverified');setError(labels[value.code]??'تعذّر فحص الموافقة');return}
        setStatus(value);setCanPrepare(value.reason==='recipient_identity_unverified');setError('')
      }).catch(()=>{if(!abort.signal.aborted){setStatus(null);setError('تعذّر فحص الموافقة')}})
    return ()=>abort.abort()
  },[open,contactId,connectionId,refresh])
  async function save(action:'grant'|'revoke'){
    if(disabled||busy||!contactId||!status||status.revision===null||!confirmed)return
    onMutation?.(true);setBusy(true);setError('')
    try{
      const res=await fetch('/api/agent-tasks/recipient-consent',{
        method:'POST',headers:{'content-type':'application/json'},cache:'no-store',
        body:JSON.stringify({contactId,connectionId,action,expectedRevision:status.revision,
          confirmed:true,requestId:crypto.randomUUID(),attestedAt:action==='grant'?new Date().toISOString():null}),
      })
      const value=await res.json()
      if(!res.ok)throw Error(labels[value.code]??'تعذّر حفظ الموافقة')
    }catch(cause){setError(cause instanceof Error?cause.message:'تعذّر حفظ الموافقة')}
    finally{setStatus(null);setConfirmed(false);setRefresh(n=>n+1);setBusy(false);onMutation?.(false)}
  }
  async function prepare(){
    if(disabled||busy||!contactId||!canPrepare)return
    onMutation?.(true);setBusy(true);setError('');setNotice('')
    try{
      const res=await fetch('/api/agent-tasks/recipient-consent',{
        method:'POST',headers:{'content-type':'application/json'},cache:'no-store',
        body:JSON.stringify({action:'prepare',contactId,connectionId}),
      })
      const value=await res.json()
      if(!res.ok||value.prepared!==true)throw Error(labels[value.code]??'تعذّر تهيئة المحادثة')
      setNotice(value.identityReady?'تم تجهيز المحادثة دون إرسال رسالة. يمكنك الآن تسجيل الموافقة.':
        'تم تجهيز المحادثة، لكن الهوية تحتاج مراجعة في Inbox قبل تسجيل الموافقة.')
      setRefresh(n=>n+1)
    }catch(cause){setError(cause instanceof Error?cause.message:'تعذّر تهيئة المحادثة')}
    finally{setBusy(false);setConfirmed(false);onMutation?.(false)}
  }
  const current=status?.reason==='recipient_consent_evidence_current'
  return <Card>
    <CardHeader>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="text-sm">موافقة المستهدف المستقلة — TEST</CardTitle>
        <Button type="button" size="sm" variant="outline" disabled={busy||disabled}
          aria-expanded={open} onClick={()=>{setOpen(!open);setStatus(null);setContactId('');setConfirmed(false);setCanPrepare(false);setNotice('');setError('')}}>
          {open?'إغلاق':'فحص وتسجيل الموافقة'}
        </Button>
      </div>
    </CardHeader>
    {open?<CardContent className="space-y-3 text-sm">
      <p className="text-xs text-muted-foreground">تسجيل دليل الموافقة فقط، لا يفعّل Pilot ولا يسمح بالإرسال بمفرده. يلزم وجود هوية موثّقة في الجلسة المختارة.</p>
      <label className="block space-y-1">
        <span>المستهدف</span>
        <select className="h-10 w-full rounded-md border bg-background px-3 text-sm"
          value={contactId} disabled={disabled||busy}
          onChange={e=>{setContactId(e.target.value);setStatus(null);setConfirmed(false);setCanPrepare(false);setNotice('');setError('')}}>
          <option value="">اختر رقمًا</option>
          {contacts.filter(c=>contactIds.includes(c.id)).map(c=><option key={c.id} value={c.id}>{c.name||'جهة اتصال'} · {c.phone}</option>)}
        </select>
      </label>
      {error?<p role="alert" className="text-destructive break-words">{error}</p>:null}
      {notice?<p role="status" className="rounded-md border bg-muted/30 p-2 text-sm">{notice}</p>:null}
      {canPrepare&&contactId?<div className="space-y-2 rounded-lg border p-3">
        <p className="text-xs text-muted-foreground">للرقم الجديد: جهّز المحادثة على الجلسة المختارة دون إرسال رسالة. الهوية الغامضة تحتاج التحقق من Inbox.</p>
        <Button type="button" size="sm" variant="outline" disabled={disabled||busy} onClick={()=>void prepare()}>
          {busy?'جارٍ التهيئة...':'تهيئة المحادثة دون إرسال'}
        </Button>
      </div>:null}
      {contactId&&!status&&!error?<p role="status" className="text-muted-foreground">جارٍ الفحص...</p>:null}
      {status?<div className="space-y-2 rounded-lg border p-3">
        <p role="status" className="font-medium">{labels[status.reason]??'حالة الموافقة غير مؤكدة'}</p>
        {status.revision!==null&&status.reason!=='recipient_identity_unverified'?<>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={confirmed} disabled={disabled||busy}
              onChange={e=>setConfirmed(e.target.checked)}/>
            <span>{current?'أؤكد إلغاء موافقة هذا المستهدف على هذه الجلسة.':'أؤكد الآن أن صاحب الرقم وافق صراحةً عبر مكالمة هاتفية على تلقي رسائل مهام واتساب. صلاحية الدليل 24 ساعة.'}</span>
          </label>
          <Button type="button" variant={current?'destructive':'default'} disabled={disabled||busy||!confirmed}
            onClick={()=>void save(current?'revoke':'grant')}>
            {busy?'جارٍ الحفظ...':current?'إلغاء الموافقة':'تسجيل الموافقة'}
          </Button>
        </>:null}
      </div>:null}
    </CardContent>:null}
  </Card>
}
