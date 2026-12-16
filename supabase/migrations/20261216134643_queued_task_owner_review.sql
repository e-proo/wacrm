-- Records a review receipt only. A queued task review is not recipient consent or a send permit.
CREATE TABLE wacrm_internal.queued_task_owner_reviews_v1 (
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES public.ai_agent_tasks(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  scope_digest text NOT NULL CHECK (scope_digest ~ '^[0-9a-f]{64}$'),
  recorded_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, task_id, actor_id, scope_digest)
);
ALTER TABLE wacrm_internal.queued_task_owner_reviews_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wacrm_internal.queued_task_owner_reviews_v1 FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT, INSERT ON wacrm_internal.queued_task_owner_reviews_v1 TO service_role;
CREATE POLICY queued_task_owner_review_read_v1 ON wacrm_internal.queued_task_owner_reviews_v1 FOR SELECT TO service_role USING (true);
CREATE POLICY queued_task_owner_review_insert_v1 ON wacrm_internal.queued_task_owner_reviews_v1 FOR INSERT TO service_role WITH CHECK (true);

CREATE FUNCTION public.review_queued_agent_task_v1(p_account uuid,p_actor uuid,p_task uuid,p_digest text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE
  t public.ai_agent_tasks%ROWTYPE;
  v_contact_id text;
  v_digest text;
  v_recorded_at timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles
    WHERE account_id=p_account AND user_id=p_actor AND account_role::text='owner') THEN
    RETURN pg_catalog.jsonb_build_object('code','owner_required');
  END IF;
  SELECT * INTO t FROM public.ai_agent_tasks WHERE account_id=p_account AND id=p_task;
  IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('code','task_not_found'); END IF;
  -- Accept exactly one of the two supported one-contact storage formats.
  IF t.target_policy ? 'selectedContactIds' THEN
    IF t.target_policy ? 'selectedContactId'
      OR pg_catalog.jsonb_typeof(t.target_policy->'selectedContactIds') IS DISTINCT FROM 'array' THEN
      RETURN pg_catalog.jsonb_build_object('code','task_not_bounded');
    END IF;
    IF pg_catalog.jsonb_array_length(t.target_policy->'selectedContactIds') <> 1 THEN
      RETURN pg_catalog.jsonb_build_object('code','task_not_bounded');
    END IF;
    v_contact_id:=t.target_policy->'selectedContactIds'->>0;
  ELSE
    v_contact_id:=t.target_policy->>'selectedContactId';
  END IF;
  IF t.status<>'queued' OR t.task_type<>'coverage.sourcing' OR t.task_type_version<>2
    OR t.trigger_type<>'manual' OR t.channel<>'whatsapp'
    OR t.max_targets IS DISTINCT FROM 1 OR t.max_attempts_per_target IS DISTINCT FROM 1
    OR NOT (COALESCE(v_contact_id,'') ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
    OR NOT (COALESCE(t.target_policy ->> 'whatsappConnectionId','') ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
    OR NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.account_id=p_account AND c.id::text=v_contact_id)
    OR NOT EXISTS (SELECT 1 FROM public.whatsapp_connections c WHERE c.account_id=p_account AND c.id::text=t.target_policy->>'whatsappConnectionId')
  THEN RETURN pg_catalog.jsonb_build_object('code','task_not_bounded'); END IF;
  v_digest:=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(t.account_id,t.id,t.updated_at,t.status,t.task_type,t.task_type_version,
      t.trigger_type,t.trigger_ref,t.channel,t.objective,t.task_context,t.target_policy,t.budget_policy,
      t.agent_id,t.agent_revision_id,t.max_targets,t.max_attempts_per_target,t.scheduled_at)::text,'UTF8')),'hex');
  IF p_digest IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('scopeDigest',v_digest,'sendAuthorized',false);
  END IF;
  IF p_digest IS DISTINCT FROM v_digest THEN RETURN pg_catalog.jsonb_build_object('code','review_changed'); END IF;
  INSERT INTO wacrm_internal.queued_task_owner_reviews_v1(account_id,task_id,actor_id,scope_digest,recorded_at)
  VALUES(p_account,p_task,p_actor,v_digest,pg_catalog.clock_timestamp())
  ON CONFLICT (account_id,task_id,actor_id,scope_digest) DO NOTHING;
  SELECT recorded_at INTO STRICT v_recorded_at FROM wacrm_internal.queued_task_owner_reviews_v1
  WHERE account_id=p_account AND task_id=p_task AND actor_id=p_actor AND scope_digest=v_digest;
  RETURN pg_catalog.jsonb_build_object('recorded',true,'recordedAt',v_recorded_at,'sendAuthorized',false);
END $fn$;
REVOKE ALL ON FUNCTION public.review_queued_agent_task_v1(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_queued_agent_task_v1(uuid,uuid,uuid,text) TO service_role;
