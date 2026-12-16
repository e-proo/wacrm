-- REVIEW ONLY. These predicates never enqueue or authorize a send by
-- themselves. Load after SOF-115 origin tracking and the exact task digest.
CREATE FUNCTION wacrm_internal.reviewed_task_occurrence_digest_v1(
 p_account uuid,p_task uuid,p_path text,p_occurrence uuid
) RETURNS text LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT CASE
  WHEN p_path='agent' AND p_occurrence IS NULL AND t.trigger_type='manual' THEN
    wacrm_internal.bounded_task_execution_digest_v1(t)
  WHEN p_path='scheduled' AND p_occurrence IS NOT NULL AND t.trigger_type='scheduled'
   AND f.id IS NOT NULL AND f.status='completed' AND f.source_kind='schedule'
   AND s.trigger_kind='schedule' AND s.status IN ('enabled','completed')
   AND f.source_key=fo.source_key AND f.scheduled_for=fo.due_at
   AND ot.origin_ref='schedule:'||f.trigger_id::text||':'||f.source_key
   AND f.scheduled_for<=pg_catalog.clock_timestamp()
   AND f.policy_snapshot->>'policy_version'=s.policy_version::text
   AND f.policy_snapshot->>'approved_revision_id'=s.approved_revision_id::text
   AND f.policy_snapshot->>'approved_by'=s.approved_by::text
   AND f.policy_snapshot->>'overlap_policy'=s.overlap_policy
   AND f.policy_snapshot->'config'=s.config
   AND f.policy_snapshot->'filters'=s.filters
   AND t.agent_id=s.agent_id AND t.agent_revision_id=s.approved_revision_id
   AND owner.account_role::text='owner' AND active_agent.published_revision_id=s.approved_revision_id
   AND active_agent.status='active'
   AND NOT EXISTS(SELECT 1 FROM public.ai_agent_task_trigger_firings other
     WHERE other.account_id=t.account_id AND other.task_id=t.id AND other.id<>f.id)
  THEN pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(wacrm_internal.bounded_task_execution_digest_v1(t),
      s.id,s.policy_version,f.id,f.source_key,extract(epoch FROM fo.due_at),
      extract(epoch FROM fo.observed_at),f.policy_snapshot)::text,'UTF8')),'hex')
 END
 FROM public.ai_agent_tasks t
 JOIN wacrm_internal.sof115_task_origin ot ON ot.account_id=t.account_id AND ot.task_id=t.id
  AND ot.origin_type=t.trigger_type AND ot.origin_ref IS NOT DISTINCT FROM t.trigger_ref
 LEFT JOIN public.ai_agent_task_trigger_firings f ON f.account_id=t.account_id AND f.task_id=t.id AND f.id=p_occurrence
 LEFT JOIN wacrm_internal.sof115_firing_origin fo ON fo.account_id=t.account_id AND fo.firing_id=f.id
 LEFT JOIN public.ai_agent_task_triggers s ON s.account_id=t.account_id AND s.id=f.trigger_id
 LEFT JOIN public.profiles owner ON owner.account_id=t.account_id AND owner.user_id=s.approved_by
 LEFT JOIN public.ai_agents active_agent ON active_agent.account_id=t.account_id AND active_agent.id=s.agent_id
 WHERE t.account_id=p_account AND t.id=p_task AND t.channel='whatsapp'
$fn$;
REVOKE ALL ON FUNCTION wacrm_internal.reviewed_task_occurrence_digest_v1(uuid,uuid,text,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
