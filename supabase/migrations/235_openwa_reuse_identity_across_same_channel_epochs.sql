-- FIX-07: reuse the server-owned OpenWA native chat identity already stored
-- on this exact CRM conversation and connection. The active or a historical
-- membership must prove the same own-number channel; a canonical inbox
-- membership row is not a prerequisite for reusing the immutable native ID.
-- Meta signed-ingress evidence and its 24-hour window are unchanged.
CREATE OR REPLACE FUNCTION public.inbox_policy_context(
 p_account uuid,p_actor uuid,p_thread uuid,p_channel uuid,p_connection uuid DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
 t public.inbox_threads%ROWTYPE;
 ep public.whatsapp_channel_memberships%ROWTYPE;
 actor_role text;
 phone text;
 inbound record;
 ready boolean:=false;
 verified_recipient text;
 last_inbound timestamptz;
 v_now timestamptz:=clock_timestamp();
BEGIN
 SELECT account_role::text INTO actor_role
 FROM public.profiles WHERE account_id=p_account AND user_id=p_actor;
 IF NOT FOUND THEN RAISE EXCEPTION 'INBOX_POLICY_ACTOR' USING ERRCODE='42501'; END IF;

 SELECT * INTO t FROM public.inbox_threads
 WHERE account_id=p_account AND channel_id=p_channel AND id=p_thread;
 IF NOT FOUND THEN RETURN NULL; END IF;

 SELECT e.* INTO ep FROM public.whatsapp_channel_memberships e
 WHERE e.account_id=p_account AND e.channel_id=t.channel_id AND e.provider=t.provider
 AND e.valid_until IS NULL
 AND ((p_connection IS NOT NULL AND e.connection_id=p_connection)
   OR (p_connection IS NULL AND e.is_primary));
 IF p_connection IS NOT NULL AND NOT FOUND THEN RETURN NULL; END IF;

 IF ep.id IS NOT NULL THEN
  SELECT EXISTS(
   SELECT 1 FROM public.inbox_read_ready_sessions(p_account) r
   WHERE r.channel_id=t.channel_id AND r.connection_id=ep.connection_id
  ) INTO ready;

  SELECT regexp_replace(ct.phone,'[^0-9]','','g') INTO phone
  FROM public.conversations c
  JOIN public.contacts ct ON ct.id=c.contact_id AND ct.account_id=c.account_id
  WHERE c.id=t.conversation_id AND c.account_id=p_account;

  IF t.provider='openwa' THEN
   -- OpenWA inbound-processor validates the signed sender identity, resolves
   -- its CRM contact, and writes provider_chat_id through the server-only
   -- message boundary. Reuse that native destination for the same account,
   -- conversation, connection and own-number channel across reconnect epochs,
   -- even when no canonical inbox membership row was materialized.
   -- A sibling session's message is never eligible. A newer inbound with a
   -- missing/invalid destination remains visible as unresolved and prevents
   -- falling back to a guessed phone.
   SELECT m.created_at,m.provider_chat_id INTO inbound
   FROM public.messages m
   JOIN public.conversations c ON c.id=m.conversation_id AND c.account_id=p_account
   WHERE m.conversation_id=t.conversation_id
    AND m.provider='openwa' AND m.connection_id=ep.connection_id
    AND m.sender_type='customer' AND m.created_at<=v_now
    AND (
     EXISTS(
      SELECT 1 FROM public.inbox_message_memberships im
      WHERE im.account_id=p_account AND im.thread_id=t.id AND im.channel_id=t.channel_id
       AND im.provider='openwa' AND im.connection_id=ep.connection_id
       AND im.membership_id=ep.id AND im.message_id=m.id
       AND im.evidence_kind='verified_current_ingress'
     )
     OR m.created_at>=ep.valid_from
     OR EXISTS(
      SELECT 1 FROM public.whatsapp_channel_memberships previous
      WHERE previous.account_id=p_account AND previous.provider='openwa'
       AND previous.connection_id=ep.connection_id AND previous.channel_id=ep.channel_id
       AND previous.id<>ep.id AND previous.valid_until IS NOT NULL
       AND m.created_at>=previous.valid_from AND m.created_at<=previous.valid_until
     )
    )
   ORDER BY m.created_at DESC,m.id DESC LIMIT 1;
  ELSE
   -- Meta continues to require signed sender evidence for this exact epoch.
   SELECT m.created_at,m.provider_chat_id INTO inbound
   FROM public.inbox_message_memberships im
   JOIN public.messages m ON m.id=im.message_id AND m.conversation_id=im.conversation_id
    AND m.provider=im.provider AND m.connection_id=im.connection_id
   WHERE im.account_id=p_account AND im.thread_id=t.id AND im.channel_id=t.channel_id
    AND im.provider=t.provider AND im.connection_id=ep.connection_id
    AND im.membership_id=ep.id AND im.evidence_kind='verified_current_ingress'
    AND m.sender_type='customer' AND m.created_at<=v_now
    AND m.created_at>=ep.valid_from
    AND EXISTS(
     SELECT 1 FROM public.inbox_verified_message_evidence e
     WHERE e.message_id=m.id AND e.account_id=p_account AND e.membership_id=ep.id
      AND e.meta_signed_sender=phone AND e.native_message_id=m.provider_message_id
    )
   ORDER BY m.created_at DESC,m.id DESC LIMIT 1;
  END IF;

  IF t.provider='meta_cloud' THEN
   last_inbound=inbound.created_at;
   ready=ready AND wacrm_internal.inbox_meta_config_ready(p_account,ep.external_snapshot,false);
   IF phone~'^[1-9][0-9]{6,14}$' THEN verified_recipient=phone; END IF;
  ELSE
   -- Exact native inbound route only; a LID never becomes a phone. If the
   -- selected epoch has no inbound, allow an explicit valid CRM phone only
   -- when no ambiguous/native inbound exists anywhere in this parent.
   IF inbound.provider_chat_id~'^[0-9]{5,20}@lid$'
    OR (inbound.provider_chat_id~'^[1-9][0-9]{6,14}@c[.]us$'
      AND split_part(inbound.provider_chat_id,'@',1)=phone) THEN
    verified_recipient=inbound.provider_chat_id;
   ELSIF inbound.created_at IS NULL AND phone~'^[1-9][0-9]{6,14}$' AND NOT EXISTS(
    SELECT 1 FROM public.messages m
    LEFT JOIN public.inbox_message_memberships im
      ON im.message_id=m.id AND im.account_id=p_account
    WHERE m.conversation_id=t.conversation_id AND m.sender_type='customer'
     AND (m.provider IS NULL OR m.provider='openwa')
     AND (im.message_id IS NULL OR im.thread_id<>t.id
       OR m.provider_chat_id IS DISTINCT FROM phone||'@c.us'
       OR m.connection_id=ep.connection_id)
   ) THEN
    verified_recipient=phone;
   END IF;
   ready=ready AND EXISTS(
    SELECT 1 FROM public.whatsapp_connection_credentials c
    WHERE c.account_id=p_account AND c.connection_id=ep.connection_id
     AND c.provider='openwa'
   );
  END IF;
 END IF;

 RETURN jsonb_build_object(
  'thread_id',t.id,'conversation_id',t.conversation_id,'channel_id',t.channel_id,
  'provider',t.provider,'connection_id',ep.connection_id,'membership_id',ep.id,
  'ready',ready,'can_operate',actor_role IN ('owner','admin','agent'),
  'recipient',verified_recipient,'contact_phone',phone,
  'last_inbound_at',last_inbound,'server_now',v_now
 );
END $$;

REVOKE ALL ON FUNCTION public.inbox_policy_context(uuid,uuid,uuid,uuid,uuid)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.inbox_policy_context(uuid,uuid,uuid,uuid,uuid)
 TO service_role;

COMMENT ON FUNCTION public.inbox_policy_context(uuid,uuid,uuid,uuid,uuid) IS
 'FIX-07: provider-aware send policy. OpenWA reuses server-owned native chat identity scoped to the exact account/conversation/connection and same own-number channel across reconnect epochs; Meta requires signed current-epoch ingress and retains its 24-hour window.';
