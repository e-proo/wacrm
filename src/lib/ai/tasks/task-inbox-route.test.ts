import {describe,it,expect} from 'vitest'
import {projectTaskInboxRoute} from './task-inbox-route'
import {parseLocation} from '@/lib/inbox/scoped-list-model'
const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const b={connection_id:id(1),provider:'openwa',local_message_id:id(2)}
const t={conversation_id:id(3),contact_id:id(4)},p={id:id(3),contact_id:id(4)}
const m={message_id:id(2),conversation_id:id(3),connection_id:id(1),provider:'openwa',channel_id:id(5),thread_id:id(6)}
describe('exact recorded task route',()=>{
  it('opens only the existing scoped Inbox resolver with exact identifiers',()=>{
    const r=projectTaskInboxRoute(b,t,p,[m],true)!
    expect(r.connectionId).toBe(id(1))
    expect(parseLocation(r.href!.split('?')[1])).toMatchObject({invalid:false,legacy:true,parent:id(3),connection:id(1),channel:id(5),thread:id(6)})
  })
  it('never infers a route or a thread from contact, current connection, or sibling session',()=>{
    expect(projectTaskInboxRoute(null,t,p,[m],true)).toBeNull()
    expect(projectTaskInboxRoute(b,t,p,[{...m,connection_id:id(7)}],true)?.href).toBeNull()
    expect(projectTaskInboxRoute(b,t,p,[{...m,provider:'meta_cloud'}],true)?.href).toBeNull()
    expect(projectTaskInboxRoute(b,t,{...p,contact_id:id(7)},[m],true)?.href).toBeNull()
    expect(projectTaskInboxRoute(b,t,p,[m,m],true)?.href).toBeNull()
    expect(projectTaskInboxRoute(b,t,p,[m],false)?.href).toBeNull()
    expect(projectTaskInboxRoute({...b,local_message_id:null},t,p,[m],true)?.href).toBeNull()
  })
})
