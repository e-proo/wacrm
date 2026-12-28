-- SOF-115 A review candidate only. Apply to disposable CI, not a hosted project.
-- Proof is write-once, contains no chat body and is never derived from legacy
-- message timestamps. A fresh signed ingress caller supplies original occurrence;
-- canonical membership + original receipt are checked before storing any proof.
CREATE TABLE wacrm_internal.sof115_verified_outreach_inbound (
  account_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  message_id uuid PRIMARY KEY,
  provider text NOT NULL CHECK (provider IN ('meta_cloud','openwa')),
  native_id text NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(native_id)) BETWEEN 1 AND 512),
  occurred_at timestamptz NOT NULL CHECK (pg_catalog.isfinite(occurred_at)),
  CONSTRAINT sof115_outreach_inbound_logical_key UNIQUE (account_id,contact_id,provider,native_id)
);
ALTER TABLE wacrm_internal.sof115_verified_outreach_inbound ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wacrm_internal.sof115_verified_outreach_inbound FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON wacrm_internal.sof115_verified_outreach_inbound TO service_role;
CREATE POLICY sof115_outreach_inbound_read ON wacrm_internal.sof115_verified_outreach_inbound
  FOR SELECT TO service_role USING (true);
CREATE POLICY sof115_outreach_inbound_append ON wacrm_internal.sof115_verified_outreach_inbound
  FOR INSERT TO service_role WITH CHECK (true);
CREATE INDEX sof115_outreach_inbound_after_idx
  ON wacrm_internal.sof115_verified_outreach_inbound (account_id,contact_id,occurred_at DESC,message_id);

CREATE FUNCTION public.sof115_capture_verified_outreach_inbound(
  p_account uuid,p_conversation uuid,p_message uuid,p_provider text,p_connection uuid,
  p_native text,p_at timestamptz,p_original_event text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $f$
DECLARE v_contact uuid;
BEGIN
  IF p_account IS NULL OR p_conversation IS NULL OR p_message IS NULL OR p_connection IS NULL
     OR p_provider IS NULL OR p_provider NOT IN ('meta_cloud','openwa')
     OR p_native IS NULL OR pg_catalog.length(pg_catalog.btrim(p_native)) NOT BETWEEN 1 AND 512
     OR p_at IS NULL OR NOT pg_catalog.isfinite(p_at) OR p_at>pg_catalog.clock_timestamp()
     OR p_at<'2001-09-09 01:46:40+00'::timestamptz
     OR (p_provider='meta_cloud' AND p_original_event IS NOT NULL)
     OR (p_provider='openwa' AND (p_original_event IS NULL OR p_original_event='')) THEN RETURN false; END IF;

  SELECT c.contact_id INTO v_contact FROM public.inbox_message_memberships im
    JOIN public.messages m ON m.id=im.message_id AND m.conversation_id=im.conversation_id
    JOIN public.conversations c ON c.id=im.conversation_id AND c.account_id=im.account_id
    JOIN public.contacts ct ON ct.id=c.contact_id AND ct.account_id=c.account_id
    WHERE im.message_id=p_message AND im.account_id=p_account AND im.conversation_id=p_conversation
      AND im.evidence_kind='verified_current_ingress' AND im.provider=p_provider AND im.connection_id=p_connection
      AND m.sender_type='customer' AND m.provider=p_provider AND m.connection_id=p_connection
      AND m.provider_message_id=p_native AND m.created_at=p_at
      AND m.content_type NOT IN ('reaction','system')
      AND ((p_provider='meta_cloud' AND im.evidence_ref='meta-signed-ingress:v1:'||p_message::text)
        OR (p_provider='openwa' AND EXISTS (
          SELECT 1 FROM public.inbox_canonical_messages cm
            JOIN public.inbox_message_connection_observations o ON o.canonical_id=cm.id
              AND o.account_id=cm.account_id AND o.connection_id=cm.origin_connection_id
              AND o.membership_id=cm.origin_membership_id AND o.direction='inbound'
            JOIN public.whatsapp_webhook_event_receipts r ON r.id=o.receipt_id AND r.account_id=o.account_id
              AND r.provider='openwa' AND r.connection_id=o.connection_id
            WHERE cm.id::text=im.evidence_ref AND cm.account_id=p_account
              AND cm.conversation_id=p_conversation AND cm.direction='inbound'
              AND cm.origin_connection_id=p_connection AND cm.source_message_id=p_message
              AND cm.native_message_id=p_native AND r.provider_event_id=p_original_event
              AND p_at <= r.received_at)));
  IF NOT FOUND THEN RETURN false; END IF;

  INSERT INTO wacrm_internal.sof115_verified_outreach_inbound
    (account_id,contact_id,conversation_id,message_id,provider,native_id,occurred_at)
  VALUES (p_account,v_contact,p_conversation,p_message,p_provider,p_native,p_at)
  ON CONFLICT DO NOTHING;

  RETURN EXISTS (SELECT 1 FROM wacrm_internal.sof115_verified_outreach_inbound e
    WHERE e.message_id=p_message AND e.account_id=p_account AND e.contact_id=v_contact
      AND e.conversation_id=p_conversation AND e.provider=p_provider
      AND e.native_id=p_native AND e.occurred_at=p_at);
END $f$;
REVOKE ALL ON FUNCTION public.sof115_capture_verified_outreach_inbound(uuid,uuid,uuid,text,uuid,text,timestamptz,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sof115_capture_verified_outreach_inbound(uuid,uuid,uuid,text,uuid,text,timestamptz,text)
  TO service_role;

CREATE FUNCTION wacrm_internal.sof115_find_verified_inbound_after(
  p_account uuid,p_contact uuid,p_after timestamptz
) RETURNS uuid LANGUAGE sql STABLE SECURITY INVOKER SET search_path=''
AS $f$
  SELECT e.message_id FROM wacrm_internal.sof115_verified_outreach_inbound e
    JOIN public.inbox_message_memberships im ON im.message_id=e.message_id AND im.account_id=e.account_id
      AND im.conversation_id=e.conversation_id AND im.evidence_kind='verified_current_ingress'
    JOIN public.conversations c ON c.id=e.conversation_id AND c.account_id=e.account_id AND c.contact_id=e.contact_id
    WHERE p_after IS NOT NULL AND pg_catalog.isfinite(p_after)
      AND e.account_id=p_account AND e.contact_id=p_contact AND e.occurred_at>p_after
    ORDER BY e.occurred_at DESC,e.message_id LIMIT 1
$f$;
REVOKE ALL ON FUNCTION wacrm_internal.sof115_find_verified_inbound_after(uuid,uuid,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION wacrm_internal.sof115_find_verified_inbound_after(uuid,uuid,timestamptz)
  TO service_role;
