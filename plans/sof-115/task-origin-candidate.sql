-- REVIEW ONLY: after outreach-release-candidate.sql. Not an active migration.
-- Database-owned occurrence provenance for Agent Tasks; no flag, queue, send,
-- approval, broadcast, automation, direct, API or template writes.
CREATE TABLE wacrm_internal.sof115_task_origin (
  account_id uuid NOT NULL, task_id uuid NOT NULL,
  origin_type text NOT NULL CHECK(origin_type IN ('manual','scheduled','business_event','system')),
  origin_ref text, observed_at timestamptz NOT NULL CHECK(pg_catalog.isfinite(observed_at)),
  PRIMARY KEY(account_id,task_id)
);
CREATE TABLE wacrm_internal.sof115_firing_origin (
  account_id uuid NOT NULL, firing_id uuid NOT NULL, source_key text NOT NULL,
  due_at timestamptz NOT NULL CHECK(pg_catalog.isfinite(due_at)),
  observed_at timestamptz NOT NULL CHECK(pg_catalog.isfinite(observed_at)),
  PRIMARY KEY(account_id,firing_id)
);
ALTER TABLE wacrm_internal.sof115_task_origin ENABLE ROW LEVEL SECURITY;
ALTER TABLE wacrm_internal.sof115_firing_origin ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wacrm_internal.sof115_task_origin,wacrm_internal.sof115_firing_origin FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON wacrm_internal.sof115_task_origin,wacrm_internal.sof115_firing_origin TO service_role;
CREATE POLICY sof115_task_origin_read ON wacrm_internal.sof115_task_origin FOR SELECT TO service_role USING(true);
CREATE POLICY sof115_task_origin_insert ON wacrm_internal.sof115_task_origin FOR INSERT TO service_role WITH CHECK(true);
CREATE POLICY sof115_firing_origin_read ON wacrm_internal.sof115_firing_origin FOR SELECT TO service_role USING(true);
CREATE POLICY sof115_firing_origin_insert ON wacrm_internal.sof115_firing_origin FOR INSERT TO service_role WITH CHECK(true);

CREATE FUNCTION wacrm_internal.sof115_record_task_origin() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  -- Same account lock as release, so an origin cannot observe an uncommitted
  -- cutoff as completed. Ignore caller-writable created_at.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||NEW.account_id::text));
  INSERT INTO wacrm_internal.sof115_task_origin(account_id,task_id,origin_type,origin_ref,observed_at)
  VALUES(NEW.account_id,NEW.id,NEW.trigger_type,NEW.trigger_ref,pg_catalog.clock_timestamp()) ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
CREATE FUNCTION wacrm_internal.sof115_record_firing_origin() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF NEW.source_kind='schedule' AND NEW.scheduled_for IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||NEW.account_id::text));
    INSERT INTO wacrm_internal.sof115_firing_origin(account_id,firing_id,source_key,due_at,observed_at)
    VALUES(NEW.account_id,NEW.id,NEW.source_key,NEW.scheduled_for,pg_catalog.clock_timestamp()) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
-- A/B/D candidate must have already removed direct browser task writes.
CREATE TRIGGER sof115_task_origin_insert AFTER INSERT ON public.ai_agent_tasks
  FOR EACH ROW EXECUTE FUNCTION wacrm_internal.sof115_record_task_origin();
CREATE TRIGGER sof115_firing_origin_insert AFTER INSERT ON public.ai_agent_task_trigger_firings
  FOR EACH ROW EXECUTE FUNCTION wacrm_internal.sof115_record_firing_origin();
REVOKE ALL ON FUNCTION wacrm_internal.sof115_record_task_origin(),wacrm_internal.sof115_record_firing_origin()
  FROM PUBLIC,anon,authenticated,service_role;

-- Decision preview, NOT authorization to send or an adapter callback.
-- Callers supply an exact reservation ID; all provenance is resolved by SQL.
CREATE FUNCTION public.preview_sof115_agent_task_text_v1(p_account uuid,p_reservation uuid)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  v_task uuid; v_contact uuid; v_kind text; v_ref text;
  s wacrm_internal.sof115_outreach_state%ROWTYPE;
  t wacrm_internal.sof115_task_origin%ROWTYPE;
  v_firings bigint; v_eligible bigint;
BEGIN
  IF p_account IS NULL OR p_reservation IS NULL THEN RETURN 'unverified_origin'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account::text));
  SELECT a.id,x.contact_id,a.trigger_type,a.trigger_ref
   INTO v_task,v_contact,v_kind,v_ref FROM public.ai_agent_task_outbound_messages m
   JOIN public.ai_agent_tasks a ON a.account_id=m.account_id AND a.id=m.task_id
   JOIN public.ai_agent_task_targets x ON x.account_id=m.account_id AND x.id=m.task_target_id AND x.task_id=a.id
   WHERE m.account_id=p_account AND m.id=p_reservation AND m.message_kind='text';
  IF NOT FOUND OR v_contact IS NULL THEN RETURN 'out_of_scope'; END IF;
  SELECT * INTO s FROM wacrm_internal.sof115_outreach_state WHERE account_id=p_account AND contact_id=v_contact;
  IF NOT FOUND THEN RETURN 'unchanged'; END IF;
  IF s.ambiguous OR NOT s.matched THEN RETURN 'unverified_origin'; END IF;
  IF s.optout_version IS NOT NULL OR s.admin_forever OR s.admin_until>pg_catalog.clock_timestamp()
    THEN RETURN 'suppressed'; END IF;
  IF s.released_at IS NULL THEN RETURN 'unchanged'; END IF;
  SELECT * INTO t FROM wacrm_internal.sof115_task_origin WHERE account_id=p_account AND task_id=v_task;
  IF NOT FOUND OR (t.origin_type,t.origin_ref) IS DISTINCT FROM (v_kind,v_ref) THEN RETURN 'unverified_origin'; END IF;
  IF t.observed_at<=s.released_at THEN RETURN 'old_work'; END IF;
  IF t.origin_type='scheduled' THEN
    SELECT pg_catalog.count(*),pg_catalog.count(*) FILTER(WHERE
       f.source_kind='schedule' AND f.status='completed'
       AND f.source_key=o.source_key AND f.scheduled_for=o.due_at
       AND t.origin_ref='schedule:'||f.trigger_id::text||':'||f.source_key
       AND o.observed_at>s.released_at AND o.due_at>s.released_at)
     INTO v_firings,v_eligible
     FROM public.ai_agent_task_trigger_firings f
     LEFT JOIN wacrm_internal.sof115_firing_origin o ON o.account_id=f.account_id AND o.firing_id=f.id
     WHERE f.account_id=p_account AND f.task_id=v_task;
    IF v_firings<>1 OR v_eligible<>1 THEN RETURN 'old_or_unverified_occurrence'; END IF;
  ELSIF t.origin_type<>'manual' THEN RETURN 'out_of_scope'; END IF;
  RETURN 'new_text_work_only';
END $$;
REVOKE ALL ON FUNCTION public.preview_sof115_agent_task_text_v1(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.preview_sof115_agent_task_text_v1(uuid,uuid) TO service_role;
