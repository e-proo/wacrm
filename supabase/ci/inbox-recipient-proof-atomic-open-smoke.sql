-- SOF-94 TEST smoke: catalog, atomic RPC contract, RLS and ACL assertions.
-- Run against TEST after migrations 236-244. This file performs no data writes.
DO $smoke$
DECLARE
  v_table oid := to_regclass('wacrm_internal.inbox_recipient_identity_proofs');
  v_private oid := to_regprocedure('wacrm_internal.inbox_open_thread_for_recipient(uuid,uuid,uuid,text,text,uuid,uuid,uuid)');
  v_public oid := to_regprocedure('public.inbox_open_thread_for_recipient(uuid,uuid,uuid,text,text,uuid,uuid,uuid)');
  v_def text;
  v_public_definer boolean;
  v_private_definer boolean;
BEGIN
  IF v_table IS NULL OR v_private IS NULL OR v_public IS NULL THEN RAISE EXCEPTION 'SOF94_SMOKE_OBJECT_MISSING'; END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=v_table) THEN RAISE EXCEPTION 'SOF94_SMOKE_RLS_DISABLED'; END IF;
  IF has_table_privilege('anon',v_table,'SELECT') OR has_table_privilege('anon',v_table,'INSERT') OR has_table_privilege('anon',v_table,'UPDATE') OR has_table_privilege('anon',v_table,'DELETE')
     OR has_table_privilege('authenticated',v_table,'SELECT') OR has_table_privilege('authenticated',v_table,'INSERT') OR has_table_privilege('authenticated',v_table,'UPDATE') OR has_table_privilege('authenticated',v_table,'DELETE') THEN RAISE EXCEPTION 'SOF94_SMOKE_BROWSER_TABLE_GRANT'; END IF;
  IF NOT has_table_privilege('service_role',v_table,'SELECT') OR NOT has_table_privilege('service_role',v_table,'INSERT') OR NOT has_table_privilege('service_role',v_table,'UPDATE')
     OR has_table_privilege('service_role',v_table,'DELETE') THEN RAISE EXCEPTION 'SOF94_SMOKE_SERVICE_TABLE_GRANT'; END IF;
  SELECT prosecdef INTO v_private_definer FROM pg_proc WHERE oid=v_private;
  SELECT prosecdef INTO v_public_definer FROM pg_proc WHERE oid=v_public;
  IF v_private_definer IS DISTINCT FROM true OR v_public_definer IS DISTINCT FROM false THEN RAISE EXCEPTION 'SOF94_SMOKE_FUNCTION_SECURITY_MODE'; END IF;
  IF has_function_privilege('anon',v_public,'EXECUTE') OR has_function_privilege('authenticated',v_public,'EXECUTE') OR NOT has_function_privilege('service_role',v_public,'EXECUTE')
     OR has_function_privilege('anon',v_private,'EXECUTE') OR has_function_privilege('authenticated',v_private,'EXECUTE') OR NOT has_function_privilege('service_role',v_private,'EXECUTE') THEN RAISE EXCEPTION 'SOF94_SMOKE_FUNCTION_ACL'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='wacrm_internal' AND tablename='inbox_recipient_identity_proofs' AND indexname='inbox_recipient_identity_proofs_one_current_contact_scope_uidx')
     OR NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='wacrm_internal' AND tablename='inbox_recipient_identity_proofs' AND indexname='inbox_recipient_identity_proofs_one_current_lid_scope_uidx')
     OR NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='wacrm_internal' AND tablename='inbox_recipient_identity_proofs' AND indexname='inbox_recipient_identity_proofs_membership_fk_idx')
     OR NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='wacrm_internal' AND tablename='inbox_recipient_identity_proofs' AND indexname='inbox_recipient_identity_proofs_verified_by_fk_idx') THEN RAISE EXCEPTION 'SOF94_SMOKE_PROOF_INDEXES'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=v_table AND conname='inbox_recipient_identity_proofs_max_age_check')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=v_table AND conname='inbox_recipient_identity_proofs_terminal_state_check') THEN RAISE EXCEPTION 'SOF94_SMOKE_PROOF_LIFECYCLE'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=v_table AND tgname='inbox_guard_recipient_identity_proof' AND NOT tgisinternal) THEN RAISE EXCEPTION 'SOF94_SMOKE_PROOF_TRIGGER'; END IF;
  IF regexp_replace('+96777777777','[^0-9]','','g') <> '96777777777' OR regexp_replace('96777777777','[^0-9]','','g') <> '96777777777'
     OR '+96777777777' !~ '^\+?[1-9][0-9]{6,14}$' OR '96777777777' !~ '^\+?[1-9][0-9]{6,14}$'
     OR '09677777777' ~ '^\+?[1-9][0-9]{6,14}$' OR '12345' ~ '^\+?[1-9][0-9]{6,14}$' THEN RAISE EXCEPTION 'SOF94_SMOKE_PHONE_NORMALIZATION'; END IF;
  SELECT pg_get_functiondef(v_private) INTO v_def;
  IF position('inbox_policy_context' in v_def)=0 OR position('INSERT INTO public.conversations' in v_def)=0 OR position('INSERT INTO public.inbox_threads' in v_def)=0
     OR position('ON CONFLICT (account_id, phone_normalized)' in v_def)=0
     OR position('ON CONFLICT (account_id, contact_id)' in v_def)=0
     OR position('ON CONFLICT (account_id, conversation_id, channel_id)' in v_def)=0
     OR position('INSERT INTO public.messages' in v_def)>0 OR position('inbox_action_intents' in v_def)>0 OR position('openwa_deferred_events' in v_def)>0 THEN RAISE EXCEPTION 'SOF94_SMOKE_RPC_SIDE_EFFECT_BOUNDARY'; END IF;
  RAISE NOTICE 'SOF94_SMOKE_OK';
END
$smoke$;
