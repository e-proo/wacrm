-- SOF-114C REVIEW ONLY; not an active migration. Disposable CI only.
-- Retain the existing suppression projection. Only tightening operations are exposed.
-- Account-wide channel suppression is separate from positive, scoped recipient consent.
-- No release, re-consent, provider activation, data backfill or legacy expiry rewrite.
-- Audit receipt stores opaque identifiers only. Retention/account/actor deletion
-- policy must be approved under SOF-113 before a numbered migration is generated.
CREATE TABLE wacrm_internal.outreach_suppression_receipts (
  account_id uuid NOT NULL,
  request_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  requested_state text NOT NULL CHECK (requested_state IN ('opted_out','blocked')),
  requested_until timestamptz,
  effective_state text NOT NULL CHECK (effective_state IN ('opted_out','blocked')),
  effective_until timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY(account_id,request_id)
);
ALTER TABLE wacrm_internal.outreach_suppression_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wacrm_internal.outreach_suppression_receipts FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON wacrm_internal.outreach_suppression_receipts TO service_role;
CREATE POLICY outreach_receipt_service_select ON wacrm_internal.outreach_suppression_receipts
  FOR SELECT TO service_role USING (true);
CREATE POLICY outreach_receipt_service_insert ON wacrm_internal.outreach_suppression_receipts
  FOR INSERT TO service_role WITH CHECK (true);
GRANT USAGE ON SCHEMA wacrm_internal TO service_role;
-- Existing contact ownership lookup only; no contact mutation grant.
GRANT SELECT (id,account_id) ON public.contacts TO service_role;

CREATE FUNCTION public.record_agent_outreach_suppression_v1(
  p_account uuid,p_actor uuid,p_contact uuid,p_request uuid,p_state text,p_until timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $fn$
DECLARE
  v_receipt wacrm_internal.outreach_suppression_receipts%ROWTYPE;
  v_state text;
  v_until timestamptz;
BEGIN
  IF p_account IS NULL OR p_actor IS NULL OR p_contact IS NULL OR p_request IS NULL
     OR p_state IS NULL OR p_state NOT IN ('opted_out','blocked')
     OR (p_state='opted_out' AND p_until IS NOT NULL)
     OR (p_until IS NOT NULL AND NOT pg_catalog.isfinite(p_until)) THEN
    RAISE EXCEPTION 'invalid_suppression' USING ERRCODE='22023';
  END IF;
  -- Same account evidence lock used by SOF-103 normal reserve/claim/dispatch.
  -- Never take W07 lock after this lock; this RPC does not change W07 state.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account::text));
  PERFORM 1 FROM public.profiles p WHERE p.account_id=p_account AND p.user_id=p_actor
    AND p.account_role IN ('owner','admin') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.account_id=p_account AND c.id=p_contact) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_receipt FROM wacrm_internal.outreach_suppression_receipts
    WHERE account_id=p_account AND request_id=p_request;
  IF FOUND THEN
    IF v_receipt.actor_id IS DISTINCT FROM p_actor OR v_receipt.contact_id IS DISTINCT FROM p_contact
       OR v_receipt.requested_state IS DISTINCT FROM p_state
       OR v_receipt.requested_until IS DISTINCT FROM p_until THEN
      RAISE EXCEPTION 'suppression_request_conflict' USING ERRCODE='22023';
    END IF;
    -- Historical receipt, never a current authorization or send grant.
    RETURN pg_catalog.jsonb_build_object('recorded',true,'requestId',p_request,'replayed',true,
      'state',v_receipt.effective_state,'suppressedUntil',v_receipt.effective_until);
  END IF;
  IF p_until IS NOT NULL AND p_until<=pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'invalid_suppression_expiry' USING ERRCODE='22023';
  END IF;

  -- Atomic monotonic merge: an opted-out state cannot be downgraded, permanent
  -- cannot become timed, and a deadline cannot shorten. Legacy timed opt-outs
  -- are not backfilled; an explicit new opt-out is permanent.
  INSERT INTO public.ai_outreach_contact_controls AS c
    (account_id,contact_id,channel,state,suppressed_until,source,created_by)
  VALUES(p_account,p_contact,'whatsapp',p_state,p_until,'admin',p_actor)
  ON CONFLICT(account_id,contact_id,channel) DO UPDATE SET
    state=CASE WHEN c.state='opted_out' OR EXCLUDED.state='opted_out'
      THEN 'opted_out' ELSE 'blocked' END,
    suppressed_until=CASE WHEN c.suppressed_until IS NULL OR EXCLUDED.suppressed_until IS NULL
      THEN NULL ELSE GREATEST(c.suppressed_until,EXCLUDED.suppressed_until) END
  RETURNING c.state,c.suppressed_until INTO v_state,v_until;
  INSERT INTO wacrm_internal.outreach_suppression_receipts
    (account_id,request_id,contact_id,actor_id,requested_state,requested_until,effective_state,effective_until)
  VALUES(p_account,p_request,p_contact,p_actor,p_state,p_until,v_state,v_until);
  RETURN pg_catalog.jsonb_build_object('recorded',true,'requestId',p_request,'replayed',false,
    'state',v_state,'suppressedUntil',v_until);
END
$fn$;
REVOKE ALL ON FUNCTION public.record_agent_outreach_suppression_v1(uuid,uuid,uuid,uuid,text,timestamptz)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_agent_outreach_suppression_v1(uuid,uuid,uuid,uuid,text,timestamptz) TO service_role;

-- Preserve existing member read RLS and existing service-role writer compatibility.
GRANT SELECT ON public.ai_outreach_contact_controls TO authenticated;
REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON public.ai_outreach_contact_controls FROM PUBLIC,anon,authenticated;
DO $acl$
DECLARE c record;
BEGIN
  FOR c IN SELECT attname FROM pg_catalog.pg_attribute
    WHERE attrelid='public.ai_outreach_contact_controls'::regclass AND attnum>0 AND NOT attisdropped
  LOOP
    EXECUTE pg_catalog.format('REVOKE INSERT (%I),UPDATE (%I) ON public.ai_outreach_contact_controls FROM PUBLIC,anon,authenticated',c.attname,c.attname);
  END LOOP;
END
$acl$;
