-- REFERENCE SNAPSHOT ONLY — NOT A SUPABASE CLI MIGRATION.
-- Supabase CLI migration history uses 14-digit timestamp prefixes. This
-- numeric file is retained for review/reference only; it is not applied by
-- `supabase db reset` or `supabase db push`. Do not infer TEST/Production
-- application from this file; use the timestamped ledger migrations instead.

-- SOF-109: inbox_read_thread_rows already projects the verified channel
-- label and own phone. Reuse that payload instead of evaluating the channel
-- directory a second time in the filtered-list wrapper.
CREATE OR REPLACE FUNCTION public.inbox_read_filtered_rows(
  p_account uuid,p_actor uuid,p_scope text,p_channel uuid,p_status text,
  p_search text,p_unread boolean,p_assignment text,p_tags uuid[],
  p_company text,p_exact uuid
)
RETURNS TABLE(row_id uuid,sort_at timestamptz,payload jsonb)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path=pg_catalog,public
AS $$
 SELECT r.row_id,r.sort_at,r.payload||jsonb_build_object(
  'channel_name',r.payload->>'channel_name',
  'own_phone',r.payload->>'own_phone',
  'assigned_agent_id',ap.user_id,
  'assigned_agent_name',ap.full_name,
  'assigned_to_me',coalesce(c.assigned_agent_id=p_actor,false)
 )
 FROM public.inbox_read_thread_rows(
   p_account,p_scope,p_channel,NULL,NULL,p_status,NULL
 ) r
 JOIN public.conversations c
   ON c.account_id=p_account AND c.id=(r.payload->>'conversation_id')::uuid
 JOIN public.contacts ct
   ON ct.account_id=p_account AND ct.id=c.contact_id
 LEFT JOIN public.profiles ap
   ON ap.account_id=p_account AND ap.user_id=c.assigned_agent_id
 WHERE (p_exact IS NULL OR r.row_id=p_exact)
 AND (NOT p_unread OR CASE
   WHEN r.payload->>'scope'='unknown'
     THEN coalesce((r.payload->>'legacy_crm_unread')::bigint,0)>0
   ELSE coalesce((r.payload->>'unread_count_known')::bigint,0)>0
 END)
 AND (p_assignment='all'
   OR (p_assignment='mine' AND c.assigned_agent_id=p_actor)
   OR (p_assignment='unassigned' AND c.assigned_agent_id IS NULL))
 AND (p_company IS NULL OR btrim(ct.company)=p_company)
 AND (coalesce(cardinality(p_tags),0)=0 OR EXISTS(
   SELECT 1 FROM public.contact_tags x
   JOIN public.tags tg ON tg.id=x.tag_id AND tg.account_id=p_account
   WHERE x.contact_id=ct.id AND tg.id=ANY(p_tags)
 ))
 AND (p_search IS NULL OR strpos(
   lower(concat_ws(' ',ct.name,ct.phone,ct.company,r.payload->>'preview')),
   lower(p_search)
 )>0)
$$;

REVOKE ALL ON FUNCTION public.inbox_read_filtered_rows(
  uuid,uuid,text,uuid,text,text,boolean,text,uuid[],text,uuid
) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inbox_read_filtered_rows(
  uuid,uuid,text,uuid,text,text,boolean,text,uuid[],text,uuid
) TO service_role;
