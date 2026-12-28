import {validId} from '@/lib/inbox/scoped-list-model'
export type TaskInboxRoute = {connectionId:string;provider:'meta_cloud'|'openwa';href:string|null}
type Binding={connection_id?:unknown;provider?:unknown;local_message_id?:unknown}
type Target={conversation_id?:unknown;contact_id?:unknown}
type Parent={id:unknown;contact_id:unknown}
type Membership={message_id:unknown;conversation_id:unknown;connection_id:unknown;provider:unknown;channel_id:unknown;thread_id:unknown}
export function projectTaskInboxRoute(binding:Binding|null|undefined,target:Target|null|undefined,parent:Parent|null|undefined,memberships:readonly Membership[],scopedEnabled:boolean):TaskInboxRoute|null{
  if(!binding||!validId(binding.connection_id)||(binding.provider!=='openwa'&&binding.provider!=='meta_cloud'))return null
  const route:TaskInboxRoute={connectionId:binding.connection_id,provider:binding.provider,href:null}
  if(!scopedEnabled||!target||!parent||!validId(binding.local_message_id)||!validId(target.conversation_id)||!validId(target.contact_id)||parent.id!==target.conversation_id||parent.contact_id!==target.contact_id)return route
  const matches=memberships.filter(m=>m.message_id===binding.local_message_id&&m.conversation_id===target.conversation_id&&m.connection_id===binding.connection_id&&m.provider===binding.provider&&validId(m.channel_id)&&validId(m.thread_id))
  if(matches.length!==1)return route
  const m=matches[0]
  // Existing Inbox resolve flow revalidates current account, channel and
  // thread. Historical route is evidence, not authority to send/reply.
  route.href='/inbox?'+new URLSearchParams({c:target.conversation_id,connection:binding.connection_id,channel:m.channel_id as string,thread:m.thread_id as string}).toString()
  return route
}
