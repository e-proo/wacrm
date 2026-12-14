-- REVIEW ONLY. Install in a disposable DB after C and ingress-evidence-candidate.sql.
-- No backfill. Invalidated or pre-existing projection rows are not releasable.
-- No provider, scheduler, queue, consent, W07 or worker mutations.
CREATE TABLE wacrm_internal.sof115_outreach_state (
  account_id uuid NOT NULL, contact_id uuid NOT NULL,
  matched boolean NOT NULL DEFAULT false,
  ambiguous boolean NOT NULL DEFAULT false,
  optout_version uuid, optout_at timestamptz,
  admin_forever boolean NOT NULL DEFAULT false, admin_until timestamptz,
  released_at timestamptz,
  PRIMARY KEY (account_id, contact_id)
);
CREATE TABLE wacrm_internal.sof115_release_receipts (
  account_id uuid NOT NULL, request_id uuid NOT NULL, contact_id uuid NOT NULL,
  actor_id uuid NOT NULL, optout_version uuid NOT NULL, inbound_message_id uuid NOT NULL,
  released_at timestamptz NOT NULL,
  PRIMARY KEY(account_id, request_id)
);
ALTER TABLE wacrm_internal.sof115_outreach_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE wacrm_internal.sof115_release_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wacrm_internal.sof115_outreach_state, wacrm_internal.sof115_release_receipts FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON wacrm_internal.sof115_outreach_state TO service_role;
GRANT SELECT,INSERT ON wacrm_internal.sof115_release_receipts TO service_role;
CREATE POLICY sof115_projection_service ON wacrm_internal.sof115_outreach_state FOR ALL TO service_role USING(true) WITH CHECK(true);
CREATE POLICY sof115_receipt_service_read ON wacrm_internal.sof115_release_receipts FOR SELECT TO service_role USING(true);
CREATE POLICY sof115_receipt_service_insert ON wacrm_internal.sof115_release_receipts FOR INSERT TO service_role WITH CHECK(true);

-- C writes projection first, then its append-only receipt. An unpaired write
-- invalidates proof, and old/untracked UPDATE/DELETE cannot bless a legacy row.
-- Share C's account lock. Lock before writes to preserve existing lock order.
CREATE FUNCTION wacrm_internal.sof115_track_projection() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v_account uuid; v_contact uuid;
BEGIN
  IF TG_OP='UPDATE' AND (NEW.account_id,NEW.contact_id,NEW.channel) IS DISTINCT FROM
     (OLD.account_id,OLD.contact_id,OLD.channel) THEN
    RAISE EXCEPTION 'projection scope is immutable' USING ERRCODE='22023';
  END IF;
  v_account:=CASE WHEN TG_OP='DELETE' THEN OLD.account_id ELSE NEW.account_id END;
  v_contact:=CASE WHEN TG_OP='DELETE' THEN OLD.contact_id ELSE NEW.contact_id END;
  INSERT INTO wacrm_internal.sof115_outreach_state AS s(account_id,contact_id,ambiguous)
    VALUES(v_account,v_contact,TG_OP<>'INSERT')
  ON CONFLICT(account_id,contact_id) DO UPDATE SET
    ambiguous=s.ambiguous OR NOT s.matched OR TG_OP='DELETE', matched=false;
  RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER sof115_track_projection AFTER INSERT OR UPDATE OR DELETE ON public.ai_outreach_contact_controls
  FOR EACH ROW EXECUTE FUNCTION wacrm_internal.sof115_track_projection();

CREATE FUNCTION wacrm_internal.sof115_track_c_receipt() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  UPDATE wacrm_internal.sof115_outreach_state s SET
    matched=true,
    optout_version=CASE WHEN NEW.requested_state='opted_out' THEN NEW.request_id ELSE s.optout_version END,
    optout_at=CASE WHEN NEW.requested_state='opted_out' THEN NEW.recorded_at ELSE s.optout_at END,
    admin_forever=s.admin_forever OR (NEW.requested_state='blocked' AND NEW.requested_until IS NULL),
    admin_until=CASE WHEN NEW.requested_state='blocked' THEN greatest(s.admin_until,NEW.requested_until) ELSE s.admin_until END
  WHERE s.account_id=NEW.account_id AND s.contact_id=NEW.contact_id AND NOT s.matched;
  RETURN NEW;
END $$;
CREATE TRIGGER sof115_track_c_receipt AFTER INSERT ON wacrm_internal.outreach_suppression_receipts
  FOR EACH ROW EXECUTE FUNCTION wacrm_internal.sof115_track_c_receipt();
REVOKE ALL ON FUNCTION wacrm_internal.sof115_track_projection() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION wacrm_internal.sof115_track_c_receipt() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION wacrm_internal.sof115_check_actor(p_account uuid,p_actor uuid,p_contact uuid) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  PERFORM 1 FROM public.profiles p
    WHERE p.account_id=p_account AND p.user_id=p_actor AND p.account_role IN ('owner','admin') FOR SHARE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.account_id=p_account AND c.id=p_contact) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE='42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION wacrm_internal.sof115_check_actor(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION wacrm_internal.sof115_check_actor(uuid,uuid,uuid) TO service_role;

CREATE FUNCTION public.inspect_whatsapp_outreach_release_v1(p_account uuid,p_actor uuid,p_contact uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE s wacrm_internal.sof115_outreach_state%ROWTYPE; c public.ai_outreach_contact_controls%ROWTYPE;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account::text));
  PERFORM wacrm_internal.sof115_check_actor(p_account,p_actor,p_contact);
  SELECT * INTO c FROM public.ai_outreach_contact_controls
    WHERE account_id=p_account AND contact_id=p_contact AND channel='whatsapp';
  IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('state','not_suppressed'); END IF;
  SELECT * INTO s FROM wacrm_internal.sof115_outreach_state WHERE account_id=p_account AND contact_id=p_contact;
  IF NOT FOUND OR NOT s.matched OR s.ambiguous THEN RETURN pg_catalog.jsonb_build_object('state','unavailable'); END IF;
  IF s.optout_version IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('state',CASE WHEN c.suppressed_until IS NULL OR c.suppressed_until>pg_catalog.clock_timestamp()
      THEN 'admin_blocked' ELSE 'not_suppressed' END);
  END IF;
  IF c.state<>'opted_out' OR c.suppressed_until IS NOT NULL THEN RETURN pg_catalog.jsonb_build_object('state','unavailable'); END IF;
  IF wacrm_internal.sof115_find_verified_inbound_after(p_account,p_contact,s.optout_at) IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('state','waiting');
  END IF;
  RETURN pg_catalog.jsonb_build_object('state','eligible','version',s.optout_version);
END $$;

CREATE FUNCTION public.release_whatsapp_outreach_v1(p_account uuid,p_actor uuid,p_contact uuid,p_request uuid,p_version uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE r wacrm_internal.sof115_release_receipts%ROWTYPE; s wacrm_internal.sof115_outreach_state%ROWTYPE;
        c public.ai_outreach_contact_controls%ROWTYPE; v_message uuid; v_now timestamptz;
BEGIN
  IF p_request IS NULL OR p_version IS NULL THEN RAISE EXCEPTION 'invalid request' USING ERRCODE='22023'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account::text));
  PERFORM wacrm_internal.sof115_check_actor(p_account,p_actor,p_contact);

  SELECT * INTO r FROM wacrm_internal.sof115_release_receipts WHERE account_id=p_account AND request_id=p_request;
  IF FOUND THEN
    IF (r.contact_id,r.actor_id,r.optout_version) IS DISTINCT FROM (p_contact,p_actor,p_version) THEN
      RAISE EXCEPTION 'conflicting request' USING ERRCODE='22023';
    END IF;
    -- Historical receipt only; callers must read current state again.
    RETURN pg_catalog.jsonb_build_object('released',true,'replayed',true);
  END IF;
  -- Projection lock precedes state lock, same order as projection trigger.
  SELECT * INTO c FROM public.ai_outreach_contact_controls
    WHERE account_id=p_account AND contact_id=p_contact AND channel='whatsapp' FOR UPDATE;
  SELECT * INTO s FROM wacrm_internal.sof115_outreach_state
    WHERE account_id=p_account AND contact_id=p_contact FOR UPDATE;
  IF NOT FOUND OR NOT s.matched OR s.ambiguous OR s.optout_version IS DISTINCT FROM p_version
     OR c.state IS DISTINCT FROM 'opted_out' OR c.suppressed_until IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('released',false,'state','stale');
  END IF;
  v_message:=wacrm_internal.sof115_find_verified_inbound_after(p_account,p_contact,s.optout_at);
  IF v_message IS NULL THEN RETURN pg_catalog.jsonb_build_object('released',false,'state','stale'); END IF;

  v_now:=pg_catalog.clock_timestamp();
  IF s.admin_forever OR s.admin_until>v_now THEN
    UPDATE public.ai_outreach_contact_controls SET
      state='blocked',suppressed_until=CASE WHEN s.admin_forever THEN NULL ELSE s.admin_until END
      WHERE id=c.id AND account_id=p_account;
  ELSE
    DELETE FROM public.ai_outreach_contact_controls WHERE id=c.id AND account_id=p_account;
  END IF;
  -- Reset the tracker only for this projection mutation, under both locks.
  UPDATE wacrm_internal.sof115_outreach_state SET
    optout_version=NULL,optout_at=NULL,matched=true,ambiguous=false,released_at=v_now,
    admin_forever=s.admin_forever,admin_until=s.admin_until
  WHERE account_id=p_account AND contact_id=p_contact;
  INSERT INTO wacrm_internal.sof115_release_receipts
    (account_id,request_id,contact_id,actor_id,optout_version,inbound_message_id,released_at)
  VALUES(p_account,p_request,p_contact,p_actor,p_version,v_message,v_now);
  RETURN pg_catalog.jsonb_build_object('released',true,'replayed',false);
END $$;

-- Defensive timestamp boundary. Production enablement additionally requires
-- trustworthy enqueue generation for every sender, not a client timestamp.
CREATE FUNCTION public.check_whatsapp_outreach_dispatch_v1(p_account uuid,p_contact uuid,p_work_created_at timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE s wacrm_internal.sof115_outreach_state%ROWTYPE;
BEGIN
  IF p_account IS NULL OR p_contact IS NULL OR p_work_created_at IS NULL
     OR NOT pg_catalog.isfinite(p_work_created_at) OR p_work_created_at>pg_catalog.clock_timestamp() THEN RETURN false; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account::text));
  IF NOT EXISTS(SELECT 1 FROM public.contacts WHERE account_id=p_account AND id=p_contact) THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM public.ai_outreach_contact_controls WHERE account_id=p_account AND contact_id=p_contact
    AND channel='whatsapp' AND (suppressed_until IS NULL OR suppressed_until>pg_catalog.clock_timestamp())) THEN RETURN false; END IF;
  SELECT * INTO s FROM wacrm_internal.sof115_outreach_state WHERE account_id=p_account AND contact_id=p_contact;
  IF FOUND AND (s.ambiguous OR NOT s.matched OR (s.released_at IS NOT NULL AND p_work_created_at<=s.released_at)) THEN RETURN false; END IF;
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.inspect_whatsapp_outreach_release_v1(uuid,uuid,uuid),
  public.release_whatsapp_outreach_v1(uuid,uuid,uuid,uuid,uuid),
  public.check_whatsapp_outreach_dispatch_v1(uuid,uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.inspect_whatsapp_outreach_release_v1(uuid,uuid,uuid),
  public.release_whatsapp_outreach_v1(uuid,uuid,uuid,uuid,uuid),
  public.check_whatsapp_outreach_dispatch_v1(uuid,uuid,timestamptz) TO service_role;
