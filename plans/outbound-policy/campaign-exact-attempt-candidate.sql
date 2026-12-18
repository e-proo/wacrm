-- REVIEW ONLY: isolated campaign reserve/begin candidate.
-- Prerequisites: baseline 176/177, W07 204, Inbox 205+, SOF-115 check_whatsapp_outreach_dispatch_v1.
-- No publication, external writer, trusted consent creation, grants, jobs, or hosted execution.
-- A real writer must share W07/sof103 locks, authenticate actual explicit campaign opt-in,
-- freeze exact content in an owner confirmation ceremony and attest original work creation.
-- A single new draft / single recipient, no normal campaign lease, no automatic retries.
CREATE TABLE wacrm_internal.reviewed_campaign_policy_v1 (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id),
  connection_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('meta_cloud','openwa')),
  path text NOT NULL CHECK (path IN ('broadcast','campaign')),
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  w07_policy_digest text CHECK (w07_policy_digest ~ '^[0-9a-f]{64}$'),
  accepted_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK ((provider='openwa') = (w07_policy_digest IS NOT NULL)),
  CHECK (pg_catalog.isfinite(expires_at) AND expires_at>accepted_at),
  FOREIGN KEY (account_id,provider,connection_id) REFERENCES public.whatsapp_connections(account_id,provider,id)
);
CREATE UNIQUE INDEX reviewed_campaign_policy_current_v1
 ON wacrm_internal.reviewed_campaign_policy_v1(account_id,connection_id,path) WHERE revoked_at IS NULL;

CREATE TABLE wacrm_internal.reviewed_campaign_recipient_consent_v1 (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id),
  contact_id uuid NOT NULL, provider text NOT NULL CHECK (provider IN ('meta_cloud','openwa')),
  connection_id uuid NOT NULL, channel_id uuid NOT NULL, membership_id uuid NOT NULL,
  purpose text NOT NULL CHECK (purpose='campaign_explicit'),
  revision bigint NOT NULL CHECK (revision>0),
  source_message_id uuid NOT NULL,
  challenge_id uuid NOT NULL,
  recipient_identity_digest text NOT NULL CHECK (recipient_identity_digest ~ '^[0-9a-f]{64}$'),
  granted_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, revoked_at timestamptz,
  CHECK (pg_catalog.isfinite(expires_at) AND expires_at>granted_at),
  UNIQUE (account_id,provider,source_message_id),
  UNIQUE (account_id,challenge_id),
  UNIQUE (account_id,contact_id,provider,connection_id,membership_id,purpose,revision),
  FOREIGN KEY (account_id,contact_id) REFERENCES public.contacts(account_id,id),
  FOREIGN KEY (account_id,provider,channel_id,connection_id,membership_id)
    REFERENCES public.whatsapp_channel_memberships(account_id,provider,channel_id,connection_id,id)
);

CREATE TABLE wacrm_internal.reviewed_campaign_grants_v1 (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id),
  path text NOT NULL CHECK(path IN ('broadcast','campaign')),
  broadcast_id uuid NOT NULL REFERENCES public.broadcasts(id),
  recipient_id uuid NOT NULL REFERENCES public.broadcast_recipients(id),
  actor_id uuid NOT NULL REFERENCES auth.users(id),
  policy_id uuid NOT NULL REFERENCES wacrm_internal.reviewed_campaign_policy_v1(id),
  policy_digest text NOT NULL CHECK (policy_digest ~ '^[0-9a-f]{64}$'),
  consent_id uuid NOT NULL REFERENCES wacrm_internal.reviewed_campaign_recipient_consent_v1(id),
  template_id uuid NOT NULL REFERENCES public.message_templates(id),
  finalized_revision_digest text NOT NULL CHECK (finalized_revision_digest ~ '^[0-9a-f]{64}$'),
  payload_digest text NOT NULL CHECK(payload_digest ~ '^[0-9a-f]{64}$'),
  original_work_created_at timestamptz NOT NULL,
  confirmed_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (pg_catalog.isfinite(original_work_created_at) AND original_work_created_at<=confirmed_at),
  CHECK (pg_catalog.isfinite(expires_at) AND expires_at>confirmed_at),
  UNIQUE (account_id,broadcast_id,recipient_id)
);

CREATE TABLE wacrm_internal.reviewed_campaign_attempts_v1 (
  grant_id uuid PRIMARY KEY REFERENCES wacrm_internal.reviewed_campaign_grants_v1(id),
  attempt_key text NOT NULL UNIQUE,
  reserved_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK (consumed_at IS NULL OR consumed_at>=reserved_at)
);

ALTER TABLE wacrm_internal.reviewed_campaign_policy_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE wacrm_internal.reviewed_campaign_recipient_consent_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE wacrm_internal.reviewed_campaign_grants_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE wacrm_internal.reviewed_campaign_attempts_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wacrm_internal.reviewed_campaign_policy_v1,
 wacrm_internal.reviewed_campaign_recipient_consent_v1,wacrm_internal.reviewed_campaign_grants_v1,
 wacrm_internal.reviewed_campaign_attempts_v1 FROM PUBLIC,anon,authenticated,service_role;

-- Hashes do not contain raw identifier material in the proof rows; existing contact and
-- recipient snapshot columns hold the phone. Include identity epoch and contact UUID.
CREATE FUNCTION wacrm_internal.reviewed_campaign_identity_digest_v1(
 p_account uuid,p_contact uuid,p_provider text,p_connection uuid,p_member uuid,p_phone text
) RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path='' AS $f$
 SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
  pg_catalog.jsonb_build_array('wacrm-campaign-identity-v1',p_account,p_contact,p_provider,p_connection,p_member,p_phone)::text,'UTF8')),'hex')
$f$;

-- Deliberately exclude counters, status and dispatch timestamps written by the
-- existing settlement triggers. Include the actual editable campaign composition.
CREATE FUNCTION wacrm_internal.reviewed_campaign_revision_digest_v1(
 b public.broadcasts,r public.broadcast_recipients,m public.message_templates
) RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path='' AS $f$
 SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
  pg_catalog.jsonb_build_array('wacrm-campaign-snapshot-v1',b.id,b.account_id,b.user_id,b.created_at,
  b.name,b.template_name,b.template_language,b.template_variables,b.audience_filter,b.scheduled_at,b.total_recipients,
  b.broadcast_header_media_url,r.id,r.broadcast_id,r.contact_id,r.created_at,r.provider,r.connection_id,
  r.recipient_phone_snapshot,r.template_params,m.id,m.account_id,m.name,m.language,m.category,m.header_type,
  m.header_content,m.body_text,m.footer_text,m.buttons,m.status,m.updated_at)::text,'UTF8')),'hex')
$f$;

CREATE FUNCTION wacrm_internal.reviewed_campaign_attempt_locked_v1(
 p_begin boolean,p_path text,p_approval_id uuid,p_account_id uuid,p_connection_id uuid,
 p_provider text,p_recipient text,p_attempt_key text,p_payload_digest text,
 p_preview wacrm_internal.reviewed_campaign_grants_v1 DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $f$
DECLARE
 v_grant wacrm_internal.reviewed_campaign_grants_v1%ROWTYPE;
 v_policy wacrm_internal.reviewed_campaign_policy_v1%ROWTYPE;
 v_consent wacrm_internal.reviewed_campaign_recipient_consent_v1%ROWTYPE;
 v_attempt wacrm_internal.reviewed_campaign_attempts_v1%ROWTYPE;
 b public.broadcasts%ROWTYPE; r public.broadcast_recipients%ROWTYPE;
 m public.message_templates%ROWTYPE; v_now timestamptz; v_pilot boolean;
BEGIN
 IF NOT COALESCE(p_begin IS NOT NULL AND p_path IN ('broadcast','campaign')
    AND p_provider IN ('meta_cloud','openwa') AND p_approval_id IS NOT NULL
    AND p_account_id IS NOT NULL AND p_connection_id IS NOT NULL
    AND p_recipient ~ '^[1-9][0-9]{6,14}$' AND p_payload_digest ~ '^[0-9a-f]{64}$',false)
 THEN RETURN false; END IF;
 -- Standard shared order, no network under locks. A future consent/policy
 -- writer MUST take these locks before inserting, revoking or replacing evidence.
 IF p_provider='openwa' THEN
   PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('w07-operational:'||p_account_id::text));
 END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('sof103-evidence:'||p_account_id::text));
 IF p_preview.id IS NULL THEN
   SELECT * INTO v_grant FROM wacrm_internal.reviewed_campaign_grants_v1
     WHERE id=p_approval_id AND account_id=p_account_id AND path=p_path AND payload_digest=p_payload_digest
       AND revoked_at IS NULL FOR UPDATE NOWAIT;
   IF NOT FOUND THEN RETURN false; END IF;
 ELSE
   IF p_begin OR p_preview.id IS DISTINCT FROM p_approval_id OR p_preview.account_id IS DISTINCT FROM p_account_id
      OR p_preview.path IS DISTINCT FROM p_path OR p_preview.payload_digest IS DISTINCT FROM p_payload_digest
      OR p_preview.revoked_at IS NOT NULL THEN RETURN false; END IF;
   v_grant:=p_preview;
 END IF;
 IF p_attempt_key IS DISTINCT FROM ('broadcast:'||v_grant.broadcast_id::text||':'||v_grant.recipient_id::text) THEN RETURN false; END IF;
 SELECT * INTO v_policy FROM wacrm_internal.reviewed_campaign_policy_v1
   WHERE id=v_grant.policy_id AND account_id=p_account_id AND path=p_path AND provider=p_provider
   AND connection_id=p_connection_id AND digest=v_grant.policy_digest AND revoked_at IS NULL FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO v_consent FROM wacrm_internal.reviewed_campaign_recipient_consent_v1
   WHERE id=v_grant.consent_id AND account_id=p_account_id AND provider=p_provider AND connection_id=p_connection_id
   AND purpose='campaign_explicit' AND revoked_at IS NULL FOR SHARE NOWAIT;
 IF NOT FOUND OR EXISTS (
   SELECT 1 FROM wacrm_internal.reviewed_campaign_recipient_consent_v1 newer
   WHERE newer.account_id=v_consent.account_id AND newer.contact_id=v_consent.contact_id
     AND newer.provider=v_consent.provider AND newer.connection_id=v_consent.connection_id
     AND newer.membership_id=v_consent.membership_id AND newer.purpose=v_consent.purpose
     AND newer.revision>v_consent.revision
 ) THEN RETURN false; END IF;
 PERFORM 1 FROM public.profiles WHERE account_id=p_account_id AND user_id=v_grant.actor_id
   AND account_role::text='owner' AND v_policy.owner_id=v_grant.actor_id FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO b FROM public.broadcasts WHERE id=v_grant.broadcast_id AND account_id=p_account_id
   AND status='draft' AND total_recipients=1 AND scheduled_at IS NULL AND broadcast_header_media_url IS NULL
   AND created_at=v_grant.original_work_created_at FOR UPDATE NOWAIT;
 IF NOT FOUND OR EXISTS (SELECT 1 FROM public.broadcast_delivery_jobs j WHERE j.broadcast_id=b.id)
   THEN RETURN false; END IF;
 SELECT * INTO r FROM public.broadcast_recipients
   WHERE id=v_grant.recipient_id AND broadcast_id=b.id AND contact_id=v_consent.contact_id
     AND provider=p_provider AND connection_id=p_connection_id
     AND (recipient_phone_snapshot=p_recipient OR (p_preview.id IS NOT NULL AND recipient_phone_snapshot IS NULL))
     AND status=(CASE WHEN p_begin THEN 'sending' ELSE 'pending' END) FOR UPDATE NOWAIT;
 IF NOT FOUND OR EXISTS (SELECT 1 FROM public.broadcast_recipients rr WHERE rr.broadcast_id=b.id AND rr.id<>r.id)
   THEN RETURN false; END IF;
 IF p_preview.id IS NOT NULL THEN r.recipient_phone_snapshot:=p_recipient; END IF;
 SELECT * INTO m FROM public.message_templates
   WHERE id=v_grant.template_id AND account_id=p_account_id AND name=b.template_name AND language=b.template_language
   AND (header_type IS NULL OR header_type='text')
   AND (p_provider<>'meta_cloud' OR status='APPROVED') FOR SHARE NOWAIT;
 IF NOT FOUND OR wacrm_internal.reviewed_campaign_revision_digest_v1(b,r,m) IS DISTINCT FROM v_grant.finalized_revision_digest
   THEN RETURN false; END IF;
 PERFORM 1 FROM public.contacts ct
   WHERE ct.account_id=p_account_id AND ct.id=r.contact_id AND pg_catalog.regexp_replace(ct.phone,'[^0-9]','','g')=p_recipient
   AND wacrm_internal.reviewed_campaign_identity_digest_v1(p_account_id,ct.id,p_provider,p_connection_id,v_consent.membership_id,p_recipient)
      =v_consent.recipient_identity_digest FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM public.whatsapp_channel_memberships mm JOIN public.whatsapp_connections cc
   ON cc.account_id=mm.account_id AND cc.provider=mm.provider AND cc.id=mm.connection_id
   WHERE mm.id=v_consent.membership_id AND mm.account_id=p_account_id AND mm.provider=p_provider
   AND mm.connection_id=p_connection_id AND mm.channel_id=v_consent.channel_id
   AND mm.valid_until IS NULL AND mm.valid_from<=pg_catalog.clock_timestamp()
   AND cc.archived_at IS NULL AND
   ((p_provider='meta_cloud' AND cc.status='connected' AND cc.provider_external_id=mm.external_snapshot)
     OR (p_provider='openwa' AND cc.status IN ('ready','connected') AND cc.session_id=mm.session_snapshot
        AND cc.instance_id IS NOT DISTINCT FROM mm.instance_snapshot)) FOR SHARE OF mm,cc NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;
 IF p_provider='meta_cloud' THEN
   PERFORM 1 FROM public.whatsapp_config wc JOIN public.whatsapp_channel_memberships mm
     ON mm.account_id=wc.account_id AND mm.external_snapshot=wc.phone_number_id
     WHERE mm.id=v_consent.membership_id AND wc.account_id=p_account_id FOR SHARE OF wc NOWAIT;
   IF NOT FOUND THEN RETURN false; END IF;
 ELSE
   -- Keep W07 V1/V2 and any other internal manual-only version closed.
   PERFORM 1 FROM public.whatsapp_openwa_consent_state cs
   JOIN public.whatsapp_openwa_policy_versions pv ON pv.is_current AND pv.version=cs.policy_version AND pv.digest=cs.policy_digest
   JOIN public.whatsapp_openwa_consent_audit ca ON ca.account_id=cs.account_id AND ca.id=cs.accepted_event_id AND
     ca.action='accept' AND ca.revision=cs.revision AND ca.policy_version=pv.version AND ca.policy_digest=pv.digest
   JOIN public.whatsapp_openwa_activation_state act ON act.account_id=cs.account_id AND act.connection_id=p_connection_id
     AND act.status='enabled' AND act.consent_event_id=ca.id
   JOIN public.whatsapp_openwa_activation_audit aa ON aa.account_id=act.account_id AND aa.connection_id=act.connection_id
     AND aa.revision=act.revision AND aa.new_status='enabled' AND aa.consent_event_id=ca.id
   WHERE cs.account_id=p_account_id AND cs.status='accepted' AND pv.digest=v_policy.w07_policy_digest AND pv.version='openwa-internal-test-v4-all-path-review'
     AND b.created_at>=pv.approved_at FOR SHARE OF pv,cs,act NOWAIT;
   IF NOT FOUND THEN RETURN false; END IF;
   SELECT g.pilot_enabled INTO v_pilot FROM public.whatsapp_connection_guardrails g
     WHERE g.account_id=p_account_id AND g.connection_id=p_connection_id
       AND NOT g.manual_paused AND (g.circuit_open_until IS NULL OR g.circuit_open_until<=pg_catalog.clock_timestamp())
     FOR SHARE NOWAIT;
   IF NOT FOUND THEN RETURN false; END IF;
   IF v_pilot THEN
     PERFORM 1 FROM public.whatsapp_openwa_pilot_allowlist a
       WHERE a.account_id=p_account_id AND a.connection_id=p_connection_id AND a.workload='broadcast'
         AND a.active AND a.approved_at<=pg_catalog.clock_timestamp() AND a.expires_at>pg_catalog.clock_timestamp()
         AND a.recipient_hash=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
          'openwa-pilot:v1:'||p_account_id::text||':'||p_connection_id::text||':'||p_recipient||'@c.us','UTF8')),'hex')
       FOR SHARE NOWAIT;
     IF NOT FOUND THEN RETURN false; END IF;
   END IF;
 END IF;
 IF public.check_whatsapp_outreach_dispatch_v1(p_account_id,r.contact_id,v_grant.original_work_created_at) IS DISTINCT FROM true
    THEN RETURN false; END IF;
 v_now:=pg_catalog.clock_timestamp();
 IF v_policy.accepted_at>b.created_at OR v_consent.granted_at>b.created_at
   OR v_grant.confirmed_at>b.created_at+interval '10 minutes'
   OR v_grant.confirmed_at>v_now OR least(v_policy.expires_at,v_consent.expires_at,v_grant.expires_at)<=v_now
   THEN RETURN false; END IF;

 IF p_preview.id IS NOT NULL THEN RETURN true; END IF;
 IF p_begin THEN
   UPDATE wacrm_internal.reviewed_campaign_attempts_v1 SET consumed_at=v_now
     WHERE grant_id=v_grant.id AND attempt_key=p_attempt_key AND consumed_at IS NULL
       AND reserved_at>v_now-interval '90 seconds' AND reserved_at=r.dispatch_reserved_at
     RETURNING * INTO v_attempt;
   RETURN FOUND;
 END IF;
 INSERT INTO wacrm_internal.reviewed_campaign_attempts_v1(grant_id,attempt_key,reserved_at)
   VALUES (v_grant.id,p_attempt_key,v_now) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE public.broadcast_recipients SET status='sending', error_message=NULL,dispatch_reserved_at=v_now
   WHERE id=r.id AND broadcast_id=b.id AND status='pending';
 IF NOT FOUND THEN RAISE EXCEPTION 'reviewed campaign reservation lost' USING ERRCODE='40001'; END IF;
 RETURN true;
EXCEPTION WHEN lock_not_available THEN RETURN false;
END
$f$;

CREATE FUNCTION public.reserve_reviewed_campaign_outbound_attempt_v1(
 p_path text,p_approval_id uuid,p_account_id uuid,p_connection_id uuid,p_provider text,
 p_recipient text,p_attempt_key text,p_payload_digest text
) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path='' AS $f$
 SELECT wacrm_internal.reviewed_campaign_attempt_locked_v1(false,p_path,p_approval_id,p_account_id,p_connection_id,
  p_provider,p_recipient,p_attempt_key,p_payload_digest)
$f$;
CREATE FUNCTION public.begin_reviewed_campaign_outbound_attempt_v1(
 p_path text,p_approval_id uuid,p_account_id uuid,p_connection_id uuid,p_provider text,
 p_recipient text,p_attempt_key text,p_payload_digest text
) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path='' AS $f$
 SELECT wacrm_internal.reviewed_campaign_attempt_locked_v1(true,p_path,p_approval_id,p_account_id,p_connection_id,
  p_provider,p_recipient,p_attempt_key,p_payload_digest)
$f$;

REVOKE ALL ON FUNCTION wacrm_internal.reviewed_campaign_identity_digest_v1(uuid,uuid,text,uuid,uuid,text),
 wacrm_internal.reviewed_campaign_revision_digest_v1(public.broadcasts,public.broadcast_recipients,public.message_templates),
 wacrm_internal.reviewed_campaign_attempt_locked_v1(boolean,text,uuid,uuid,uuid,text,text,text,text,wacrm_internal.reviewed_campaign_grants_v1)
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.reserve_reviewed_campaign_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text),
 public.begin_reviewed_campaign_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.reserve_reviewed_campaign_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text),
 public.begin_reviewed_campaign_outbound_attempt_v1(text,uuid,uuid,uuid,text,text,text,text) TO service_role;
