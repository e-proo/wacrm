-- REVIEW ONLY: run after campaign-exact-attempt-candidate.sql in disposable CI.
-- The writer consumes independently established policy and campaign_explicit
-- recipient consent; no policy publication, opt-in creation, lease or send.
CREATE FUNCTION public.review_bounded_openwa_campaign_v1(
 p_account_id uuid,p_actor_id uuid,p_broadcast_id uuid,p_path text,p_expected_preview text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE
 b public.broadcasts%ROWTYPE; r public.broadcast_recipients%ROWTYPE;
 m public.message_templates%ROWTYPE; c public.contacts%ROWTYPE;
 pol wacrm_internal.reviewed_campaign_policy_v1%ROWTYPE;
 proof wacrm_internal.reviewed_campaign_recipient_consent_v1%ROWTYPE;
 existing wacrm_internal.reviewed_campaign_grants_v1%ROWTYPE;
 g wacrm_internal.reviewed_campaign_grants_v1%ROWTYPE;
 v_now timestamptz; v_phone text; v_preview text; v_key text;
 denied constant jsonb:='{"code":"campaign_not_eligible"}';
BEGIN
 IF p_account_id IS NULL OR p_actor_id IS NULL OR p_broadcast_id IS NULL OR
    NOT COALESCE(p_path IN ('campaign','broadcast'),false) OR
    (p_expected_preview IS NOT NULL AND p_expected_preview !~ '^[a-f0-9]{64}$')
 THEN RETURN denied; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('w07-operational:'||p_account_id::text));
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account_id::text));
 PERFORM 1 FROM public.profiles WHERE account_id=p_account_id AND user_id=p_actor_id
  AND account_role::text='owner' FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN '{"code":"owner_required"}'; END IF;
 v_now:=pg_catalog.clock_timestamp();
 SELECT * INTO b FROM public.broadcasts WHERE id=p_broadcast_id AND account_id=p_account_id
   AND status='draft' AND total_recipients=1 AND scheduled_at IS NULL AND broadcast_header_media_url IS NULL
   AND created_at<=v_now AND created_at>v_now-interval '10 minutes' FOR UPDATE NOWAIT;
 IF NOT FOUND THEN RETURN denied; END IF;
 SELECT * INTO r FROM public.broadcast_recipients WHERE broadcast_id=b.id AND status='pending'
   AND provider='openwa' AND connection_id IS NOT NULL FOR UPDATE NOWAIT;
 IF NOT FOUND OR EXISTS (SELECT 1 FROM public.broadcast_recipients x WHERE x.broadcast_id=b.id AND x.id<>r.id)
 THEN RETURN denied; END IF;
 SELECT * INTO m FROM public.message_templates WHERE account_id=p_account_id AND name=b.template_name
   AND language=b.template_language AND header_type IS NULL FOR SHARE NOWAIT;
 -- This first writer deliberately supports only one plain, parameter-free OpenWA
 -- text. Trim/parameter conversion can change reviewed bytes. The HTTP route
 -- additionally compares the real JS renderer's digest before returning preview.
 IF NOT FOUND OR m.body_text IS NULL OR pg_catalog.length(m.body_text) NOT BETWEEN 1 AND 4000
    OR m.body_text ~ '^\s|\s$|\{\{[0-9]+\}\}'
    OR COALESCE(r.template_params::jsonb,'[]'::jsonb)<>'[]'::jsonb
 THEN RETURN denied; END IF;
 SELECT * INTO c FROM public.contacts WHERE account_id=p_account_id AND id=r.contact_id FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN denied; END IF;
 v_phone:=pg_catalog.regexp_replace(c.phone,'[^0-9]','','g');
 IF v_phone IS NULL OR v_phone !~ '^[1-9][0-9]{6,14}$'
   OR (r.recipient_phone_snapshot IS NOT NULL AND r.recipient_phone_snapshot<>v_phone)
 THEN RETURN denied; END IF;
 SELECT * INTO pol FROM wacrm_internal.reviewed_campaign_policy_v1 WHERE account_id=p_account_id AND
   connection_id=r.connection_id AND provider='openwa' AND path=p_path AND owner_id=p_actor_id
   AND revoked_at IS NULL AND accepted_at<=b.created_at AND expires_at>v_now FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN denied; END IF;
 SELECT x.* INTO proof FROM wacrm_internal.reviewed_campaign_recipient_consent_v1 x
 JOIN public.whatsapp_channel_memberships mm ON mm.id=x.membership_id AND mm.valid_until IS NULL
 WHERE x.account_id=p_account_id AND x.contact_id=r.contact_id AND x.provider='openwa'
   AND x.connection_id=r.connection_id AND x.purpose='campaign_explicit'
   AND x.recipient_identity_digest=wacrm_internal.reviewed_campaign_identity_digest_v1(
       p_account_id,r.contact_id,'openwa',r.connection_id,x.membership_id,v_phone)
 ORDER BY x.revision DESC LIMIT 1 FOR SHARE OF x,mm NOWAIT;
 IF NOT FOUND OR proof.granted_at>b.created_at OR proof.revoked_at IS NOT NULL OR proof.expires_at<=v_now THEN RETURN denied; END IF;
 r.recipient_phone_snapshot:=v_phone;
 g.id:=pg_catalog.gen_random_uuid(); g.account_id:=p_account_id; g.path:=p_path; g.broadcast_id:=b.id;
 g.recipient_id:=r.id; g.actor_id:=p_actor_id; g.policy_id:=pol.id; g.policy_digest:=pol.digest;
 g.consent_id:=proof.id; g.template_id:=m.id;
 g.finalized_revision_digest:=wacrm_internal.reviewed_campaign_revision_digest_v1(b,r,m);
 g.payload_digest:=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
   '["wacrm-reviewed-outbound-content-v1",null,{"kind":"text","text":'||pg_catalog.to_json(m.body_text)::text||'}]',
   'UTF8')),'hex');
 g.original_work_created_at:=b.created_at; g.confirmed_at:=v_now;
 g.expires_at:=least(v_now+interval '5 minutes',pol.expires_at,proof.expires_at);
 v_key:='broadcast:'||b.id::text||':'||r.id::text;
 IF wacrm_internal.reviewed_campaign_attempt_locked_v1(false,p_path,g.id,p_account_id,r.connection_id,
   'openwa',v_phone,v_key,g.payload_digest,g) IS DISTINCT FROM true THEN RETURN denied; END IF;
 v_preview:=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_array(
   'wacrm-campaign-owner-preview-v1',g.account_id,g.actor_id,g.path,g.finalized_revision_digest,g.payload_digest,
   pol.id,pol.digest,pol.w07_policy_digest,proof.id,proof.revision,proof.recipient_identity_digest)::text,'UTF8')),'hex');
 IF p_expected_preview IS NULL THEN
   RETURN pg_catalog.jsonb_build_object('previewFingerprint',v_preview,'payloadDigest',g.payload_digest,
     'campaignName',b.name,'recipient',v_phone,'bodyText',m.body_text,'connectionId',r.connection_id);
 END IF;
 IF p_expected_preview<>v_preview THEN RETURN '{"code":"review_changed"}'; END IF;
 SELECT * INTO existing FROM wacrm_internal.reviewed_campaign_grants_v1
 WHERE account_id=p_account_id AND broadcast_id=b.id AND recipient_id=r.id FOR UPDATE NOWAIT;
 IF FOUND THEN
   -- Identical confirmation is idempotent but never extends an existing grant.
   IF existing.path<>g.path OR existing.actor_id<>g.actor_id OR existing.finalized_revision_digest<>g.finalized_revision_digest
      OR existing.payload_digest<>g.payload_digest OR existing.policy_id<>g.policy_id
      OR existing.policy_digest<>g.policy_digest OR existing.consent_id<>g.consent_id
      OR existing.expires_at<=v_now OR existing.revoked_at IS NOT NULL THEN RETURN '{"code":"review_changed"}'; END IF;
   g:=existing;
 ELSE
   UPDATE public.broadcast_recipients SET recipient_phone_snapshot=v_phone
   WHERE id=r.id AND broadcast_id=b.id AND recipient_phone_snapshot IS NULL;
   INSERT INTO wacrm_internal.reviewed_campaign_grants_v1 SELECT (g).*;
 END IF;
 RETURN pg_catalog.jsonb_build_object('recorded',true,'grantId',g.id,'expiresAt',g.expires_at);
EXCEPTION WHEN lock_not_available THEN RETURN denied;
END $f$;
REVOKE ALL ON FUNCTION public.review_bounded_openwa_campaign_v1(uuid,uuid,uuid,text,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.review_bounded_openwa_campaign_v1(uuid,uuid,uuid,text,text) TO service_role;

-- No work admitted here. Only return the exact pending draft bound to a current,
-- caller-owned permit; reserve and begin both repeat the durable checks.
CREATE FUNCTION public.inspect_owner_openwa_campaign_dispatch_v1(
 p_account_id uuid,p_actor_id uuid,p_broadcast_id uuid,p_grant_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $f$
DECLARE
 g wacrm_internal.reviewed_campaign_grants_v1%ROWTYPE;
 b public.broadcasts%ROWTYPE; r public.broadcast_recipients%ROWTYPE;
 denied constant jsonb:='{"code":"campaign_not_eligible"}';
BEGIN
 IF p_account_id IS NULL OR p_actor_id IS NULL OR p_broadcast_id IS NULL OR p_grant_id IS NULL THEN RETURN denied; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('w07-operational:'||p_account_id::text));
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account_id::text));
 SELECT * INTO g FROM wacrm_internal.reviewed_campaign_grants_v1
  WHERE id=p_grant_id AND account_id=p_account_id AND actor_id=p_actor_id AND broadcast_id=p_broadcast_id
        AND revoked_at IS NULL AND expires_at>pg_catalog.clock_timestamp() FOR SHARE NOWAIT;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM wacrm_internal.reviewed_campaign_attempts_v1 WHERE grant_id=g.id) THEN RETURN denied; END IF;
 SELECT * INTO b FROM public.broadcasts WHERE id=p_broadcast_id AND account_id=p_account_id FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN denied; END IF;
 SELECT * INTO r FROM public.broadcast_recipients WHERE id=g.recipient_id AND broadcast_id=b.id AND provider='openwa'
   AND connection_id IS NOT NULL AND recipient_phone_snapshot IS NOT NULL AND status='pending' FOR SHARE NOWAIT;
 IF NOT FOUND OR wacrm_internal.reviewed_campaign_attempt_locked_v1(false,g.path,g.id,p_account_id,r.connection_id,
   'openwa',r.recipient_phone_snapshot,'broadcast:'||b.id::text||':'||r.id::text,g.payload_digest,g) IS DISTINCT FROM true
 THEN RETURN denied; END IF;
 RETURN pg_catalog.jsonb_build_object('path',g.path,'recipientId',r.id,'recipient',r.recipient_phone_snapshot,
   'connectionId',r.connection_id,'templateId',g.template_id,'templateName',b.template_name,
   'templateLanguage',b.template_language,'payloadDigest',g.payload_digest);
EXCEPTION WHEN lock_not_available THEN RETURN denied;
END $f$;
REVOKE ALL ON FUNCTION public.inspect_owner_openwa_campaign_dispatch_v1(uuid,uuid,uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.inspect_owner_openwa_campaign_dispatch_v1(uuid,uuid,uuid,uuid) TO service_role;
