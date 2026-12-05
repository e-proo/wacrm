-- SOF-94/SOF-98 TEST lifecycle smoke. Uses only rollback-safe INSERT attempts:
-- expected guard exceptions are caught inside the DO block; no proof is stored.
-- Concurrency duplicate-open requires two independent sessions and is tracked
-- separately from this single-session SQL smoke.
DO $smoke$
DECLARE
  v_account uuid;
  v_contact uuid;
  v_channel uuid;
  v_connection uuid;
  v_membership uuid;
  v_actor uuid;
  v_session_snapshot text;
  v_instance_snapshot text;
  v_channel_identity_snapshot text;
  v_before bigint;
  v_after bigint;
  v_failed boolean;
  v_lid text := substring(regexp_replace(gen_random_uuid()::text,'[^0-9]','','g') from 1 for 20) || '@lid';
BEGIN
  SELECT m.account_id, c.id, m.channel_id, m.connection_id, m.id, p.user_id,
         m.session_snapshot, m.instance_snapshot, ch.identity_key
    INTO v_account, v_contact, v_channel, v_connection, v_membership, v_actor,
         v_session_snapshot, v_instance_snapshot, v_channel_identity_snapshot
  FROM public.whatsapp_channel_memberships m
  JOIN public.whatsapp_channels ch
    ON ch.account_id=m.account_id AND ch.provider=m.provider AND ch.id=m.channel_id
  JOIN public.contacts c ON c.account_id=m.account_id
  JOIN public.profiles p ON p.account_id=m.account_id
    AND p.account_role::text IN ('owner','admin','agent')
  WHERE m.provider='openwa' AND m.valid_until IS NOT NULL
  ORDER BY m.valid_until DESC, c.created_at DESC
  LIMIT 1;

  IF v_account IS NULL THEN
    RAISE NOTICE 'SOF94_LIFECYCLE_FIXTURE_SKIPPED: no historical OpenWA membership/contact/profile fixture';
    RETURN;
  END IF;

  SELECT count(*) INTO v_before
  FROM wacrm_internal.inbox_recipient_identity_proofs;

  v_failed := false;
  BEGIN
    INSERT INTO wacrm_internal.inbox_recipient_identity_proofs
      (account_id,contact_id,channel_id,connection_id,membership_id,native_lid,
       phone_fingerprint,fingerprint_key_version,evidence_source,verified_by,expires_at,
       session_snapshot,instance_snapshot,channel_identity_snapshot)
    VALUES
      (v_account,v_contact,v_channel,v_connection,v_membership,v_lid,
       decode(repeat('ab',32),'hex'),1,'openwa_reverse_lid',v_actor,
       clock_timestamp()+interval '25 hours',
       v_session_snapshot,v_instance_snapshot,v_channel_identity_snapshot);
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'INBOX_RECIPIENT_PROOF_EXPIRY' THEN RAISE; END IF;
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'SOF94_LIFECYCLE_EXPIRY_NOT_REJECTED'; END IF;

  v_failed := false;
  BEGIN
    INSERT INTO wacrm_internal.inbox_recipient_identity_proofs
      (account_id,contact_id,channel_id,connection_id,membership_id,native_lid,
       phone_fingerprint,fingerprint_key_version,evidence_source,verified_by,expires_at,
       session_snapshot,instance_snapshot,channel_identity_snapshot)
    VALUES
      (v_account,v_contact,v_channel,v_connection,v_membership,v_lid,
       decode(repeat('cd',32),'hex'),1,'openwa_reverse_lid',v_actor,
       clock_timestamp()+interval '1 hour',
       v_session_snapshot,v_instance_snapshot,v_channel_identity_snapshot);
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'INBOX_RECIPIENT_PROOF_MEMBERSHIP_NOT_READY' THEN RAISE; END IF;
    v_failed := true;
  END;
  IF NOT v_failed THEN
    RAISE EXCEPTION 'SOF94_LIFECYCLE_INACTIVE_MEMBERSHIP_NOT_REJECTED';
  END IF;

  SELECT count(*) INTO v_after
  FROM wacrm_internal.inbox_recipient_identity_proofs;
  IF v_after <> v_before THEN
    RAISE EXCEPTION 'SOF94_LIFECYCLE_PROOF_ROW_LEAK';
  END IF;

  RAISE NOTICE 'SOF94_LIFECYCLE_SMOKE_OK: >24h expiry rejected; historical membership rejected; no proof rows leaked';
END
$smoke$;
