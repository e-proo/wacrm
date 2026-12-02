'use client'
import {useEffect,useState} from 'react'
import {useTranslations} from 'next-intl'
import {Dialog,DialogContent,DialogDescription,DialogFooter,DialogHeader,DialogTitle} from '@/components/ui/dialog'
import {Button} from '@/components/ui/button'
import {createClient} from '@/lib/supabase/client'
import {InternationalPhoneInput} from '@/components/ui/international-phone-input'
import {fetchInbox,validId,type Channel,type Connection,type InboxContext,type Page} from '@/lib/inbox/scoped-list-model'
import {buildNewThreadPayload,newThreadErrorMessageKey,type NewThreadResolution} from '@/lib/inbox/new-thread-model'
type ContactChoice={id:string;name:string|null;phone:string}
type Props={ctx:InboxContext;open:boolean;onOpenChange:(value:boolean)=>void;onCreated:(href:string,resolution:NewThreadResolution)=>void}
const headers=(ctx:InboxContext)=>({'content-type':'application/json','x-wacrm-inbox-account':ctx.accountId,'x-wacrm-inbox-actor':ctx.userId})
// The recipient is either an exact existing CRM contact or a validated E.164
// phone. The channel and ready connection remain explicit; opening never sends.
export function ScopedNewThreadDialog({ctx,open,onOpenChange,onCreated}:Props){
 const t=useTranslations('Inbox.scoped')
 const [channels,setChannels]=useState<Channel[]>([])
 const [connections,setConnections]=useState<Connection[]>([])
 const [contacts,setContacts]=useState<ContactChoice[]>([])
 const [channelId,setChannelId]=useState('')
 const [connectionId,setConnectionId]=useState('')
 const [contactId,setContactId]=useState('')
 const [mode,setMode]=useState<'contact'|'phone'>('contact')
 const [phone,setPhone]=useState('')
 const [name,setName]=useState('')
 const [search,setSearch]=useState('')
 const [busy,setBusy]=useState(false)
 const [errorKey,setErrorKey]=useState<ReturnType<typeof newThreadErrorMessageKey>|null>(null)
 useEffect(()=>{if(!open){setMode('contact');setPhone('');setName('');setContactId('');setSearch('');setErrorKey(null)}},[open])
 useEffect(()=>{
  if(!open)return
  const ctl=new AbortController()
  void fetchInbox<Page<Channel>>('channels?scope=active&limit=50',ctx,ctl.signal)
   .then(v=>{if(!ctl.signal.aborted)setChannels(v.items.filter(c=>c.scope==='active'&&c.ready))})
   .catch(()=>{if(!ctl.signal.aborted)setChannels([])})
  return()=>ctl.abort()
 },[open,ctx.accountId,ctx.userId])
 useEffect(()=>{
  const ctl=new AbortController()
  if(!open||!channelId)return()=>ctl.abort()
  void fetchInbox<Page<Connection>>('connections?scope=active&channel_id='+encodeURIComponent(channelId)+'&limit=50',ctx,ctl.signal)
   .then(v=>{if(!ctl.signal.aborted)setConnections(v.items.filter(c=>c.channel_id===channelId&&!c.archived&&c.ready))})
   .catch(()=>{if(!ctl.signal.aborted)setConnections([])})
  return()=>ctl.abort()
 },[open,channelId,ctx.accountId,ctx.userId])
 useEffect(()=>{
  if(!open||mode!=='contact')return
  let cancelled=false
  const timer=setTimeout(()=>{
   const db=createClient()
   const term=search.trim().replace(/[%_,()\\]/g,'').slice(0,60)
   let q=db.from('contacts').select('id,name,phone').eq('account_id',ctx.accountId).order('name',{ascending:true}).limit(30)
   if(term)q=q.or('name.ilike.%'+term+'%,phone.ilike.%'+term+'%')
   void (async()=>{try{const {data,error}=await q;if(!cancelled)setContacts(error?[]:(data??[]) as ContactChoice[])}
    catch{if(!cancelled)setContacts([])}})()
  },230)
  return()=>{cancelled=true;clearTimeout(timer)}
 },[open,mode,search,ctx.accountId])
 const channel=channels.find(c=>c.id===channelId)
 const connection=connections.find(c=>c.id===connectionId&&c.provider===channel?.provider&&c.ready)
 async function create(){
  if(!channel||!connection||busy)return
  const payload=buildNewThreadPayload({mode,contactId,phone,name,channelId,connectionId})
  if(!payload){setErrorKey(mode==='phone'?'actionNewThreadErrorInvalidPhone':'actionNewThreadErrorInvalidRecipient');return}
  setBusy(true);setErrorKey(null)
  try{
   const response=await fetch('/api/inbox/threads',{method:'POST',credentials:'same-origin',cache:'no-store',headers:headers(ctx),
    body:JSON.stringify(payload)})
   const result=await response.json().catch(()=>null) as Record<string,unknown>|null
   if(!response.ok){setErrorKey(newThreadErrorMessageKey(result?.error,response.status));return}
   if(!result||!validId(result.thread_id)||!validId(result.contact_id)||!validId(result.conversation_id)
      ||(result.contact_resolution!=='created'&&result.contact_resolution!=='reused')){
    setErrorKey('actionNewThreadFailed');return
   }
   const query=new URLSearchParams({scope:'active',channel:channelId,thread:result.thread_id})
   onOpenChange(false)
   onCreated('/inbox?'+query.toString(),result.contact_resolution)
  }catch{setErrorKey('actionNewThreadFailed')}
  finally{setBusy(false)}
 }
 return <Dialog open={open} onOpenChange={onOpenChange}>
  <DialogContent className="max-h-[min(90dvh,50rem)] overflow-y-auto pb-[max(1rem,env(safe-area-inset-bottom))] sm:max-w-lg">
   <DialogHeader><DialogTitle>{t('actionNewThread')}</DialogTitle><DialogDescription>{t('actionNewThreadNotice')}</DialogDescription></DialogHeader>
   <div className="space-y-3">
    <label className="block space-y-1 text-xs"><span>{t('chooseChannel')}</span>
     <select className="min-h-11 w-full min-w-0 rounded-lg border border-border bg-background px-3 text-base sm:text-sm" value={channelId} disabled={busy} onChange={e=>{setChannelId(e.target.value);setConnectionId('');setConnections([]);setErrorKey(null)}}>
      <option value="">{t('chooseChannel')}</option>
      {channels.map(c=><option value={c.id} key={c.id}>{(c.display_name||c.own_phone||c.provider)+' · '+c.provider}</option>)}
     </select>
    </label>
    <label className="block space-y-1 text-xs"><span>{t('actionChooseSender')}</span>
     <select className="min-h-11 w-full min-w-0 rounded-lg border border-border bg-background px-3 text-base sm:text-sm" value={connectionId} disabled={!channelId||busy} onChange={e=>{setConnectionId(e.target.value);setErrorKey(null)}}>
      <option value="">{t('actionChooseSender')}</option>
      {connections.map(c=><option key={c.id} value={c.id}>{(c.display_name||c.id.slice(0,8))+' · '+(c.is_primary?t('primary'):t('actionSecondary'))}</option>)}
     </select>
    </label>
    <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1" role="group" aria-label={t('actionRecipientMode')}>
     <button type="button" aria-pressed={mode==='contact'} disabled={busy} onClick={()=>{setMode('contact');setPhone('');setName('');setErrorKey(null)}} className={`min-h-11 rounded-md px-2 py-2 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${mode==='contact'?'bg-background text-foreground shadow-sm':'text-muted-foreground hover:text-foreground'}`}>{t('actionExistingContact')}</button>
     <button type="button" aria-pressed={mode==='phone'} disabled={busy} onClick={()=>{setMode('phone');setContactId('');setErrorKey(null)}} className={`min-h-11 rounded-md px-2 py-2 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${mode==='phone'?'bg-background text-foreground shadow-sm':'text-muted-foreground hover:text-foreground'}`}>{t('actionNewPhoneMode')}</button>
    </div>
    {mode==='contact'?<div className="space-y-3">
     <label className="block space-y-1 text-xs"><span>{t('actionFindContact')}</span>
      <input className="min-h-11 w-full min-w-0 rounded-lg border border-border bg-background px-3 text-base sm:text-sm" value={search} maxLength={60} onChange={e=>{setSearch(e.target.value);setContactId('');setErrorKey(null)}} placeholder={t('search')}/>
     </label>
     <label className="block space-y-1 text-xs"><span>{t('actionExistingContact')}</span>
      <select className="min-h-11 w-full min-w-0 rounded-lg border border-border bg-background px-3 text-base sm:text-sm" value={contactId} disabled={busy} onChange={e=>{setContactId(e.target.value);setErrorKey(null)}}>
       <option value="">{t('actionExistingContact')}</option>
       {contacts.map(c=><option key={c.id} value={c.id}>{(c.name||c.phone)+' · '+c.phone}</option>)}
      </select>
     </label>
    </div>:<div className="space-y-3">
     <label className="block space-y-1 text-xs"><span>{t('actionNewPhoneLabel')}</span>
      <InternationalPhoneInput onChange={value=>{setPhone(value);setErrorKey(null)}} defaultCountry="YE" disabled={busy} allowInternationalInput ariaLabel={t('actionNewPhoneLabel')}/>
     </label>
     <p className="text-xs text-muted-foreground">{t('actionNewPhoneHelp')}</p>
     <label className="block space-y-1 text-xs"><span>{t('actionContactNameOptional')}</span>
      <input className="min-h-11 w-full min-w-0 rounded-lg border border-border bg-background px-3 text-base sm:text-sm" value={name} maxLength={120} disabled={busy} onChange={e=>setName(e.target.value)} placeholder={t('actionContactNameOptional')}/>
     </label>
    </div>}
   </div>
   {errorKey&&<p role="alert" className="text-xs text-destructive">{t(errorKey)}</p>}
   <DialogFooter><Button className="min-h-11" variant="outline" onClick={()=>onOpenChange(false)} disabled={busy}>{t('actionCancelReply')}</Button><Button className="min-h-11" disabled={!connection||(mode==='contact'?!contactId:!phone)||busy} onClick={()=>void create()}>{busy?t('loading'):t('actionOpenThread')}</Button></DialogFooter>
  </DialogContent>
 </Dialog>
}
